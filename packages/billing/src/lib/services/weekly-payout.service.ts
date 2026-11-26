import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import { commercialError } from '../domain/commercial.errors';
import { payoutWeek } from '../domain/payout-calendar';
import { isPayoutProceeds } from '../domain/payout-proceeds';
import { BillingClock } from './billing-clock';

const PAYOUT_CAPTURE_LIMIT = 10000;
const PAYOUT_CAPTURE_WARNING = 8000;

@Injectable()
export class WeeklyPayoutService {
  private readonly logger = new Logger(WeeklyPayoutService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly clock: BillingClock,
  ) {}

  async generate(
    tenantId: string,
  ): Promise<{ statementId: string; isReplay: boolean } | null> {
    const now = this.clock.now();
    const week = payoutWeek(now);
    // Never fabricate a review window that was already over when recovery ran.
    // Unallocated older sources remain eligible for the next Monday cutoff.
    if (now >= week.reviewDeadlineAt) return null;
    return this.db.withSystemJobContext(
      'billing_payout',
      'finance.create',
      async (tx) => {
        await this.lock(tx, tenantId);
        const previous = await tx.payoutStatement.findUnique({
          where: {
            tenantId_periodStart_periodEnd_revision: {
              tenantId,
              periodStart: week.periodStart,
              periodEnd: week.periodEnd,
              revision: 1,
            },
          },
        });
        if (previous) return { statementId: previous.id, isReplay: true };
        const [pending] = await tx.$queryRaw<
          { pending: boolean }[]
        >`SELECT orca_payout_pending(${tenantId}::uuid,${week.cutoffAt}::timestamptz) AS pending`;
        if (pending?.pending)
          throw new ApplicationError({
            category: 'CONFLICT',
            code: 'COMMERCIAL.PAYOUT_SOURCES_PENDING',
            message:
              'Complete the committed financial sources before freezing this statement.',
            messageKey: 'commercial.PAYOUT_SOURCES_PENDING',
            retryable: true,
          });
        const sources = await tx.sellerLedgerEntry.findMany({
          where: {
            tenantId,
            accountKind: 'OPERATING',
            postedAt: { lt: week.cutoffAt },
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
                        OR: [
                          { status: 'OPEN' },
                          { resolvedAt: { gte: week.cutoffAt } },
                        ],
                      },
                    },
                  },
                ],
              },
            },
          },
          orderBy: [{ postedAt: 'asc' }, { id: 'asc' }],
          take: PAYOUT_CAPTURE_LIMIT + 1,
          include: {
            orcaPayoutLineLedgerEntryId: {
              where: { lineStatus: 'DEFERRED' },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { id: true },
            },
          },
        });
        if (sources.length > PAYOUT_CAPTURE_WARNING)
          this.logger.warn({
            code: 'COMMERCIAL.PAYOUT_CAPTURE_NEAR_LIMIT',
            tenantId,
            periodKey: week.weekKey,
            capturedRowCount: sources.length,
            captureLimit: PAYOUT_CAPTURE_LIMIT,
            action:
              'Review seller volume and arrange supported batch processing before the next cutoff.',
          });
        if (sources.length > PAYOUT_CAPTURE_LIMIT)
          throw commercialError(
            'PAYOUT_CAPTURE_LIMIT',
            'Reconcile this seller batch before generating a statement.',
            'BUSINESS_RULE',
          );
        const balance = await tx.sellerLedgerEntry.aggregate({
          where: {
            tenantId,
            accountKind: 'OPERATING',
            postedAt: { lt: week.cutoffAt },
          },
          _sum: { signedAmountVnd: true },
        });
        const closing = balance._sum.signedAmountVnd ?? new Prisma.Decimal(0);
        const proceeds = sources
          .filter(
            (row) =>
              row.signedAmountVnd.gt(0) &&
              isPayoutProceeds(row.entryType, row.sourceType),
          )
          .reduce(
            (sum, row) => sum.plus(row.signedAmountVnd),
            new Prisma.Decimal(0),
          );
        const totalLines = sources.reduce(
          (sum, row) => sum.plus(row.signedAmountVnd),
          new Prisma.Decimal(0),
        );
        const id = randomUUID();
        const [recon] = await tx.$queryRaw<
          { count: number }[]
        >`SELECT orca_payout_pending_recon(${tenantId}::uuid,${week.cutoffAt}::timestamptz) AS count`;
        await tx.payoutStatement.create({
          data: {
            id,
            tenantId,
            periodStart: week.periodStart,
            periodEnd: week.periodEnd,
            revision: 1,
            status: 'DRAFT',
            pendingReconBatchCount: recon?.count ?? 0,
            cutoffAt: week.cutoffAt,
            reviewDeadlineAt: week.reviewDeadlineAt,
            openingBalanceVnd: closing.minus(totalLines),
            closingBalanceVnd: closing,
            eligibleAmountVnd: Prisma.Decimal.max(
              0,
              Prisma.Decimal.min(closing, proceeds),
            ),
          },
        });
        if (sources.length)
          await tx.payoutLine.createMany({
            data: sources
              .filter((row) => !row.signedAmountVnd.isZero())
              .map((row) => ({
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
        // Freeze lines while DRAFT, then send atomically before the outbox can publish.
        await tx.payoutStatement.update({
          where: { id },
          data: { status: 'SENT', sentAt: now, version: { increment: 1 } },
        });
        await tx.outboxEvent.createMany({
          data: [
            {
              id: randomUUID(),
              ownerScope: 'TENANT',
              tenantId,
              aggregateType: 'payout_statement',
              aggregateId: id,
              type: 'payout.generated',
              schemaVersion: 1,
              payload: {
                version: '1.0',
                tenantId,
                statementId: id,
                cutoffAt: week.cutoffAt.toISOString(),
                reviewDeadlineAt: week.reviewDeadlineAt.toISOString(),
              },
            },
            {
              id: randomUUID(),
              ownerScope: 'TENANT',
              tenantId,
              aggregateType: 'payout_statement',
              aggregateId: id,
              type: 'payout.sent',
              schemaVersion: 1,
              payload: {
                version: '1.0',
                tenantId,
                statementId: id,
                reviewDeadlineAt: week.reviewDeadlineAt.toISOString(),
              },
            },
          ],
        });
        return { statementId: id, isReplay: false };
      },
      { tenantId, jobId: week.weekKey },
    );
  }

  async review(tenantId: string): Promise<{ reviewed: number }> {
    const now = this.clock.now();
    const rows = await this.db.withSystemJobContext(
      'billing_payout_review',
      'finance.create',
      (tx) =>
        tx.payoutStatement.findMany({
          where: {
            tenantId,
            cutoffAt: { not: null },
            // On-demand statements wait for the Seller's own confirmation; never auto-confirmed.
            cycleKind: 'WEEKLY',
            status: { in: ['DRAFT', 'SENT'] },
            reviewDeadlineAt: { lte: now },
          },
          select: { id: true },
          take: 100,
          orderBy: { reviewDeadlineAt: 'asc' },
        }),
      { tenantId, jobId: 'review-discovery' },
    );
    let reviewed = 0;
    for (const { id } of rows) {
      const changed = await this.db.withSystemJobContext(
        'billing_payout_review',
        'finance.create',
        async (tx) => {
          await this.lock(tx, tenantId);
          const row = await tx.payoutStatement.findFirst({
            where: {
              id,
              tenantId,
              cutoffAt: { not: null },
              cycleKind: 'WEEKLY',
              status: { in: ['DRAFT', 'SENT'] },
              reviewDeadlineAt: { lte: now },
            },
          });
          if (!row) return false;
          if (row.status === 'DRAFT') {
            await tx.payoutLine.updateMany({
              where: { tenantId, statementId: id, lineStatus: 'ELIGIBLE' },
              data: { lineStatus: 'DEFERRED' },
            });
            await tx.payoutStatement.update({
              where: { id },
              data: {
                status: 'CLOSED',
                closedAt: now,
                version: { increment: 1 },
              },
            });
          } else {
            // Freeze only undisputed lines as confirmed. Disputes remain open
            // and carry to a later cutoff after Accountant resolution.
            await tx.payoutLine.updateMany({
              where: {
                tenantId,
                statementId: id,
                lineStatus: 'ELIGIBLE',
                orcaPayoutDisputePayoutLineId: { some: { status: 'OPEN' } },
              },
              data: { lineStatus: 'DEFERRED' },
            });
            await tx.payoutLine.updateMany({
              where: {
                tenantId,
                statementId: id,
                lineStatus: 'ELIGIBLE',
                orcaPayoutDisputePayoutLineId: { none: { status: 'OPEN' } },
              },
              data: { lineStatus: 'CONFIRMED' },
            });
            await tx.payoutStatement.update({
              where: { id },
              data: {
                status: 'AUTO_CONFIRMED',
                confirmedAt: now,
                version: { increment: 1 },
              },
            });
          }
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                tenantId,
                ownerScope: 'TENANT',
                aggregateType: 'payout_statement',
                aggregateId: id,
                type:
                  row.status === 'DRAFT'
                    ? 'payout.unsent_expired'
                    : 'payout.auto_confirmed',
                schemaVersion: 1,
                payload: {
                  version: '1.0',
                  tenantId,
                  statementId: id,
                  reviewDeadlineAt: row.reviewDeadlineAt.toISOString(),
                },
              },
            ],
          });
          return true;
        },
        { tenantId, jobId: id },
      );
      if (changed) reviewed++;
    }
    return { reviewed };
  }

  private async lock(
    tx: Prisma.TransactionClient,
    tenantId: string,
  ): Promise<void> {
    const [scope] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT orca_payout_worker_scope(${tenantId}::uuid) AS allowed`;
    if (!scope?.allowed)
      throw commercialError(
        'BILLING_WORKER_REQUIRED',
        'Use the scoped payout worker.',
        'AUTHORIZATION',
      );
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-finance:' + tenantId},0))`;
  }
}
