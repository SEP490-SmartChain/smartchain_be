import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';

import { billingDate } from '../domain/billing-calendar';
import { commercialError } from '../domain/commercial.errors';
import { canonicalJson, sha256 } from '../domain/commercial.rules';
import { isPayoutProceeds } from '../domain/payout-proceeds';
import type {
  OnDemandPayoutCommandDto,
  PayoutMutationDto,
} from '../dto/payout.dto';
import { BillingClock } from './billing-clock';
import { ledgerSeller } from './ledger-query.service';

/** Same bound as the weekly capture: larger periods must be settled in smaller ranges. */
const ON_DEMAND_CAPTURE_LIMIT = 10000;
const MAX_PERIOD_MS = 92 * 24 * 60 * 60 * 1000;
/** The Seller may confirm or dispute for up to a week; approval waits for the confirmation. */
const ON_DEMAND_REVIEW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * On-demand statement (product decision 2026-11-24, docs/ON-DEMAND-PAYOUT.md): the Accountant
 * freezes and sends the unallocated ledger entries of a chosen period now instead of at the
 * Monday cutoff. Review, approval and the evidenced transfer then use the normal statement
 * commands. Entries already on a statement are skipped and cannot be allocated twice (DB guard).
 */
@Injectable()
export class OnDemandPayoutService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: BillingClock,
  ) {}

  async create(
    actor: AuthPrincipal,
    target: string | undefined,
    command: OnDemandPayoutCommandDto,
  ): Promise<PayoutMutationDto> {
    if (
      actor.actorScope !== 'PLATFORM' ||
      !actor.roles.includes('ORCA_ACCOUNTANT')
    )
      throw commercialError(
        'ACCOUNTANT_REQUIRED',
        'Only the current Accountant may perform this financial decision.',
        'AUTHORIZATION',
      );
    const tenantId = ledgerSeller(actor, target);
    const from = new Date(command.periodFrom);
    const to = new Date(command.periodTo);
    const now = this.clock.now();
    if (
      !(from < to) ||
      to > now ||
      to.getTime() - from.getTime() > MAX_PERIOD_MS
    )
      throw commercialError(
        'ON_DEMAND_PERIOD_INVALID',
        'Choose a period that ends no later than now and spans at most 92 days.',
        'VALIDATION',
      );
    const hash = sha256(
      canonicalJson({
        tenantId,
        actorId: actor.userId,
        kind: 'ON_DEMAND_CREATE',
        periodFrom: from.toISOString(),
        periodTo: to.toISOString(),
      }),
    );
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.create', { tenantId }),
      async (tx) => {
        // Same per-seller lock as the weekly job and statement commands.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-finance:' + tenantId},0))`;
        const old = await tx.payoutOperation.findUnique({
          where: {
            tenantId_reference: { tenantId, reference: command.operationKey },
          },
        });
        if (old) {
          const result = old.result;
          if (
            old.requestHash !== hash ||
            old.kind !== 'ON_DEMAND_CREATE' ||
            !result ||
            typeof result !== 'object' ||
            Array.isArray(result) ||
            typeof result['statementId'] !== 'string' ||
            typeof result['status'] !== 'string' ||
            typeof result['version'] !== 'number'
          )
            throw commercialError(
              'PAYOUT_OPERATION_CONFLICT',
              'This operation reference already has a different command.',
            );
          return {
            statementId: result['statementId'],
            status: result['status'],
            version: result['version'],
          };
        }
        const sources = await tx.sellerLedgerEntry.findMany({
          where: {
            tenantId,
            accountKind: 'OPERATING',
            postedAt: { gte: from, lt: to },
            entryType: {
              notIn: ['PAYOUT', 'DEPOSIT_OFFSET', 'DEPOSIT_REFUND'],
            },
            orcaPayoutLineLedgerEntryId: {
              none: {
                OR: [
                  { lineStatus: { not: 'DEFERRED' } },
                  {
                    orcaPayoutDisputePayoutLineId: {
                      some: {
                        OR: [{ status: 'OPEN' }, { resolvedAt: { gte: to } }],
                      },
                    },
                  },
                ],
              },
            },
          },
          orderBy: [{ postedAt: 'asc' }, { id: 'asc' }],
          take: ON_DEMAND_CAPTURE_LIMIT + 1,
          include: {
            orcaPayoutLineLedgerEntryId: {
              where: { lineStatus: 'DEFERRED' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { id: true },
            },
          },
        });
        if (sources.length > ON_DEMAND_CAPTURE_LIMIT)
          throw commercialError(
            'PAYOUT_CAPTURE_LIMIT',
            'Choose a shorter period before generating a statement.',
            'BUSINESS_RULE',
          );
        const lines = sources.filter((row) => !row.signedAmountVnd.isZero());
        if (!lines.length)
          throw commercialError(
            'ON_DEMAND_NOTHING_TO_SETTLE',
            'No unsettled ledger entries were posted in this period.',
            'BUSINESS_RULE',
          );
        // Cap by the whole balance at the period end, like the weekly statement: older
        // fees or earlier payouts still reduce what can be paid now.
        const balance = await tx.sellerLedgerEntry.aggregate({
          where: { tenantId, accountKind: 'OPERATING', postedAt: { lt: to } },
          _sum: { signedAmountVnd: true },
        });
        const closing = balance._sum.signedAmountVnd ?? new Prisma.Decimal(0);
        const totalLines = lines.reduce(
          (sum, row) => sum.plus(row.signedAmountVnd),
          new Prisma.Decimal(0),
        );
        const proceeds = lines
          .filter(
            (row) =>
              row.signedAmountVnd.gt(0) &&
              isPayoutProceeds(row.entryType, row.sourceType),
          )
          .reduce(
            (sum, row) => sum.plus(row.signedAmountVnd),
            new Prisma.Decimal(0),
          );
        const periodStart = new Date(`${billingDate(from)}T00:00:00Z`);
        // The header uses exclusive calendar dates; today's partial cutoff still
        // occupies one day. Exact midnight remains exclusive of the new day.
        const lastIncludedDay = billingDate(new Date(to.getTime() - 1));
        const periodEnd = new Date(`${lastIncludedDay}T00:00:00Z`);
        periodEnd.setUTCDate(periodEnd.getUTCDate() + 1);
        const previous = await tx.payoutStatement.aggregate({
          where: { tenantId, periodStart, periodEnd },
          _max: { revision: true },
        });
        const id = randomUUID();
        const reviewDeadlineAt = new Date(now.getTime() + ON_DEMAND_REVIEW_MS);
        await tx.payoutStatement.create({
          data: {
            id,
            tenantId,
            cycleKind: 'ON_DEMAND',
            periodStart,
            periodEnd,
            revision: (previous._max.revision ?? 0) + 1,
            status: 'DRAFT',
            cutoffAt: to,
            reviewDeadlineAt,
            openingBalanceVnd: closing.minus(totalLines),
            closingBalanceVnd: closing,
            eligibleAmountVnd: Prisma.Decimal.max(
              0,
              Prisma.Decimal.min(closing, proceeds),
            ),
          },
        });
        await tx.payoutLine.createMany({
          data: lines.map((row) => ({
            id: randomUUID(),
            tenantId,
            statementId: id,
            ledgerEntryId: row.id,
            includedAmountVnd: row.signedAmountVnd,
            lineStatus: 'ELIGIBLE',
            allocationKey: `${id}:${row.id}`,
            carryForwardFromLineId:
              row.orcaPayoutLineLedgerEntryId[0]?.id ?? null,
          })),
        });
        // Lines are frozen while DRAFT; sending makes the statement visible to the Seller.
        await tx.payoutStatement.update({
          where: { id },
          data: { status: 'SENT', sentAt: now, version: { increment: 1 } },
        });
        const result = { statementId: id, status: 'SENT', version: 2 };
        await tx.payoutOperation.create({
          data: {
            id: randomUUID(),
            tenantId,
            reference: command.operationKey,
            kind: 'ON_DEMAND_CREATE',
            requestHash: hash,
            result,
          },
        });
        await tx.outboxEvent.createMany({
          data: ['payout.generated', 'payout.sent'].map((type) => ({
            id: randomUUID(),
            ownerScope: 'TENANT' as const,
            tenantId,
            aggregateType: 'payout_statement',
            aggregateId: id,
            type,
            schemaVersion: 1,
            payload: {
              version: '1.0',
              tenantId,
              statementId: id,
              cycleKind: 'ON_DEMAND',
              cutoffAt: to.toISOString(),
              reviewDeadlineAt: reviewDeadlineAt.toISOString(),
              actorId: actor.userId,
            },
          })),
        });
        return result;
      },
    );
  }
}
