import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import type { CursorPaginatedData } from '@orca/shared';

import { commercialError } from '../domain/commercial.errors';
import { billingDate } from '../domain/billing-calendar';
import type {
  LedgerEntryViewDto,
  LedgerQueryDto,
  LedgerSummaryDto,
} from '../dto/ledger-query.dto';
import { BillingClock } from './billing-clock';

/** Shared by ledger and payout use cases, never a grant from a client tenant filter. */
export function ledgerSeller(actor: AuthPrincipal, target?: string): string {
  if (
    actor.actorScope === 'TENANT' &&
    actor.roles.includes('SELLER_OWNER') &&
    actor.tenantId
  ) {
    if (!target || target === actor.tenantId) return actor.tenantId;
  } else if (
    actor.actorScope === 'PLATFORM' &&
    actor.roles.some((r) => r === 'ORCA_ADMIN' || r === 'ORCA_ACCOUNTANT')
  ) {
    if (target) return target;
    throw commercialError(
      'SELLER_TARGET_REQUIRED',
      'Choose a seller financial resource.',
      'VALIDATION',
    );
  }
  throw commercialError(
    'LEDGER_SCOPE_DENIED',
    'Current financial authority for this seller is required.',
    'AUTHORIZATION',
  );
}

@Injectable()
export class LedgerQueryService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: BillingClock,
  ) {}

  async entries(
    actor: AuthPrincipal,
    query: LedgerQueryDto,
  ): Promise<CursorPaginatedData<LedgerEntryViewDto>> {
    const tenantId = ledgerSeller(actor, query.tenantId);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        const rows = await tx.sellerLedgerEntry.findMany({
          where: {
            tenantId,
            ...(query.accountKind ? { accountKind: query.accountKind } : {}),
          },
          orderBy: [{ postedAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
          select: {
            id: true,
            accountKind: true,
            entryType: true,
            signedAmountVnd: true,
            sourceType: true,
            sourceId: true,
            componentKey: true,
            effectiveAt: true,
            postedAt: true,
            reversesEntryId: true,
          },
        });
        const items = rows.slice(0, query.limit);
        const feeIds = [
          ...new Set(
            items
              .filter(
                (row) =>
                  row.entryType === 'FEE' &&
                  row.sourceType === 'BILLABLE_EVENT',
              )
              .map((row) => row.sourceId),
          ),
        ];
        const fees = feeIds.length
          ? await tx.billableEvent.findMany({
              where: { tenantId, id: { in: feeIds } },
              select: { id: true, feeType: true, refType: true, refId: true },
            })
          : [];
        const orderIds = [
          ...new Set(
            fees
              .filter(
                (fee) =>
                  fee.feeType === 'PICK_PACK_ORDER' && fee.refType === 'ORDER',
              )
              .map((fee) => fee.refId),
          ),
        ];
        // Financial authority does not grant order reads. Enrich only through
        // the actor's existing order scope; otherwise keep the generic fee kind.
        const canReadOrders =
          (actor.actorScope === 'TENANT' &&
            actor.roles.includes('SELLER_OWNER')) ||
          (actor.actorScope === 'PLATFORM' &&
            actor.roles.includes('ORCA_ADMIN'));
        const orders =
          canReadOrders && orderIds.length
            ? await this.db.withOrcaActor(
                orcaDatabaseContext(actor, 'orders.read', { tenantId }),
                (orderTx) =>
                  orderTx.order.findMany({
                    where: { tenantId, id: { in: orderIds } },
                    select: { id: true, kind: true },
                  }),
              )
            : [];
        const feeById = new Map(fees.map((fee) => [fee.id, fee]));
        const kindByOrder = new Map(
          orders.map((order) => [order.id, order.kind]),
        );
        return {
          items: items.map((row) => ({
            id: row.id,
            accountKind: row.accountKind,
            entryType: row.entryType,
            amountVnd: row.signedAmountVnd.toFixed(0),
            sourceType: row.sourceType,
            sourceId: row.sourceId,
            componentKey: row.componentKey,
            feeType: feeById.get(row.sourceId)?.feeType ?? null,
            orderKind:
              kindByOrder.get(feeById.get(row.sourceId)?.refId ?? '') ?? null,
            effectiveAt: row.effectiveAt.toISOString(),
            postedAt: row.postedAt.toISOString(),
            reversesEntryId: row.reversesEntryId,
          })),
          pagination: {
            limit: query.limit,
            hasNext: rows.length > query.limit,
            nextCursor:
              rows.length > query.limit ? (items.at(-1)?.id ?? null) : null,
          },
        };
      },
    );
  }

  async summary(
    actor: AuthPrincipal,
    target?: string,
  ): Promise<LedgerSummaryDto> {
    const tenantId = ledgerSeller(actor, target);
    const now = this.clock.now();
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-finance:' + tenantId},0))`;
        const [policy] = await tx.$queryRaw<
          { credit_limit: Prisma.Decimal | null; due_days: number }[]
        >`SELECT orca_seller_credit_limit(${tenantId}::uuid) AS credit_limit, orca_debt_due_days() AS due_days`;
        if (!policy?.credit_limit)
          throw commercialError(
            'LEDGER_NOT_FOUND',
            'The seller ledger is unavailable in this scope.',
            'NOT_FOUND',
          );
        const balances = await tx.sellerLedgerEntry.groupBy({
          by: ['accountKind'],
          where: { tenantId, postedAt: { lte: now } },
          _sum: { signedAmountVnd: true },
        });
        const operating =
          balances.find((row) => row.accountKind === 'OPERATING')?._sum
            .signedAmountVnd ?? new Prisma.Decimal(0);
        const deposit =
          balances.find((row) => row.accountKind === 'DEPOSIT')?._sum
            .signedAmountVnd ?? new Prisma.Decimal(0);
        const debt = Prisma.Decimal.max(0, operating.negated());
        let oldest: Date | null = null;
        if (debt.gt(0)) {
          const [row] = await tx.$queryRaw<{ posted_at: Date }[]>`
          WITH credits AS (SELECT coalesce(sum(signed_amount_vnd),0) AS amount FROM seller_ledger_entries WHERE tenant_id=${tenantId}::uuid AND account_kind='OPERATING' AND signed_amount_vnd>0 AND posted_at<=${now}),
          debits AS (SELECT id,posted_at,sum(-signed_amount_vnd) OVER(ORDER BY posted_at,id ROWS UNBOUNDED PRECEDING) AS total FROM seller_ledger_entries WHERE tenant_id=${tenantId}::uuid AND account_kind='OPERATING' AND signed_amount_vnd<0 AND posted_at<=${now})
          SELECT posted_at FROM debits,credits WHERE debits.total>credits.amount ORDER BY posted_at,id LIMIT 1`;
          oldest = row?.posted_at ?? null;
        }
        const age = oldest
          ? (new Date(`${billingDate(now)}T00:00:00Z`).getTime() -
              new Date(`${billingDate(oldest)}T00:00:00Z`).getTime()) /
            86400000
          : 0;
        const isOverLimit = debt.gt(policy.credit_limit);
        const isOverdue = debt.gt(0) && age > policy.due_days;
        return {
          tenantId,
          operatingBalanceVnd: operating.toFixed(0),
          depositBalanceVnd: deposit.toFixed(0),
          debtVnd: debt.toFixed(0),
          creditLimitVnd: policy.credit_limit.toFixed(0),
          debtDueDays: policy.due_days,
          oldestUnpaidAt: oldest?.toISOString() ?? null,
          isOverLimit,
          isOverdue,
          isDebtBlocked: isOverLimit || isOverdue,
        };
      },
    );
  }
}
