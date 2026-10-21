import { Injectable } from '@nestjs/common';
import type { PayoutStatement } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import type { CursorPaginatedData } from '@orca/shared';

import { commercialError } from '../domain/commercial.errors';
import type {
  PayoutLineViewDto,
  PayoutQueryDto,
  PayoutStatementViewDto,
} from '../dto/payout.dto';
import { ledgerSeller } from './ledger-query.service';

function view(row: PayoutStatement): PayoutStatementViewDto {
  return {
    id: row.id,
    tenantId: row.tenantId,
    status: row.status,
    version: row.version,
    periodStart: row.periodStart.toISOString().slice(0, 10),
    periodEnd: row.periodEnd.toISOString().slice(0, 10),
    cutoffAt: row.cutoffAt?.toISOString() ?? null,
    reviewDeadlineAt: row.reviewDeadlineAt.toISOString(),
    eligibleAmountVnd: row.eligibleAmountVnd.toFixed(0),
    openingBalanceVnd: row.openingBalanceVnd.toFixed(0),
    closingBalanceVnd: row.closingBalanceVnd.toFixed(0),
    approvedAmountVnd: row.approvedAmountVnd?.toFixed(0) ?? null,
    sentAt: row.sentAt?.toISOString() ?? null,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
    isLegacy: row.cutoffAt === null,
  };
}

@Injectable()
export class PayoutQueryService {
  constructor(private readonly db: PrismaService) {}

  async list(
    actor: AuthPrincipal,
    query: PayoutQueryDto,
  ): Promise<CursorPaginatedData<PayoutStatementViewDto>> {
    const tenantId = ledgerSeller(actor, query.tenantId);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        const rows = await tx.payoutStatement.findMany({
          where: { tenantId },
          orderBy: [{ periodEnd: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const items = rows.slice(0, query.limit);
        return {
          items: items.map(view),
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

  async detail(
    actor: AuthPrincipal,
    id: string,
    target?: string,
  ): Promise<PayoutStatementViewDto> {
    const tenantId = ledgerSeller(actor, target);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        const row = await tx.payoutStatement.findFirst({
          where: { id, tenantId },
        });
        if (!row)
          throw commercialError(
            'PAYOUT_NOT_FOUND',
            'The statement is unavailable in this seller scope.',
            'NOT_FOUND',
          );
        return view(row);
      },
    );
  }

  async lines(
    actor: AuthPrincipal,
    id: string,
    query: PayoutQueryDto,
  ): Promise<CursorPaginatedData<PayoutLineViewDto>> {
    const tenantId = ledgerSeller(actor, query.tenantId);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        if (
          !(await tx.payoutStatement.findFirst({
            where: { id, tenantId },
            select: { id: true },
          }))
        )
          throw commercialError(
            'PAYOUT_NOT_FOUND',
            'The statement is unavailable.',
            'NOT_FOUND',
          );
        const rows = await tx.payoutLine.findMany({
          where: { tenantId, statementId: id },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
          select: {
            id: true,
            ledgerEntryId: true,
            includedAmountVnd: true,
            lineStatus: true,
            carryForwardFromLineId: true,
            orcaLedgerEntry: {
              select: {
                entryType: true,
                sourceType: true,
                sourceId: true,
                postedAt: true,
              },
            },
            orcaPayoutDisputePayoutLineId: {
              select: {
                id: true,
                reason: true,
                status: true,
                disputedAmountVnd: true,
                resolutionReason: true,
                adjustmentEntryId: true,
              },
            },
          },
        });
        const items = rows.slice(0, query.limit);
        return {
          items: items.map((row) => ({
            id: row.id,
            ledgerEntryId: row.ledgerEntryId,
            amountVnd: row.includedAmountVnd.toFixed(0),
            lineStatus: row.orcaPayoutDisputePayoutLineId.some(
              (d) => d.status === 'OPEN',
            )
              ? 'DISPUTED'
              : row.lineStatus,
            carryForwardFromLineId: row.carryForwardFromLineId,
            entryType: row.orcaLedgerEntry.entryType,
            sourceType: row.orcaLedgerEntry.sourceType,
            sourceId: row.orcaLedgerEntry.sourceId,
            postedAt: row.orcaLedgerEntry.postedAt.toISOString(),
            disputes: row.orcaPayoutDisputePayoutLineId.map((d) => ({
              id: d.id,
              reason: d.reason,
              status: d.status,
              amountVnd: d.disputedAmountVnd.toFixed(0),
              resolutionReason: d.resolutionReason,
              adjustmentEntryId: d.adjustmentEntryId,
            })),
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
}
