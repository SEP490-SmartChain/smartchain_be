import { Injectable } from '@nestjs/common';
import { Prisma, type PayoutStatement } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import type { CursorPaginatedData } from '@orca/shared';

import { commercialError } from '../domain/commercial.errors';
import { payoutStatementPdf } from '../domain/payout-statement-pdf';
import type {
  PayoutLineViewDto,
  PayoutQueryDto,
  PayoutStatementViewDto,
  PayoutStatementDetailDto,
  SellerDirectoryItemDto,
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
    pendingReconBatchCount: row.pendingReconBatchCount,
    cycleKind: row.cycleKind,
  };
}

@Injectable()
export class PayoutQueryService {
  constructor(private readonly db: PrismaService) {}

  async pdf(
    actor: AuthPrincipal,
    id: string,
    target?: string,
  ): Promise<Buffer> {
    const tenantId = ledgerSeller(actor, target);
    return this.pdfForNotification(
      { ...orcaDatabaseContext(actor, 'finance.read', { tenantId }), tenantId },
      id,
    );
  }

  async pdfForNotification(
    context: OrcaDatabaseContext & { tenantId: string },
    id: string,
  ): Promise<Buffer> {
    const { tenantId } = context;
    const content = await this.db.withOrcaActor(context, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${'seller-finance:' + tenantId},0))`;
      const row = await tx.payoutStatement.findFirst({
        where: { id, tenantId },
        include: { orcaTenant: { select: { name: true } } },
      });
      if (!row)
        throw commercialError(
          'PAYOUT_NOT_FOUND',
          'The statement is unavailable in this seller scope.',
          'NOT_FOUND',
        );
      if (!row.cutoffAt || row.status === 'DRAFT')
        throw commercialError(
          'PAYOUT_PDF_NOT_SENT',
          'Only a sent current-baseline statement can be exported.',
          'BUSINESS_RULE',
        );
      const lines = await tx.payoutLine.findMany({
        where: { tenantId, statementId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 10001,
        select: {
          id: true,
          ledgerEntryId: true,
          includedAmountVnd: true,
          lineStatus: true,
          carryForwardFromLineId: true,
          orcaLedgerEntry: { select: { entryType: true } },
        },
      });
      if (lines.length > 10000)
        throw commercialError(
          'PAYOUT_EXPORT_LIMIT',
          'This statement exceeds the reviewed export limit.',
          'BUSINESS_RULE',
        );
      return {
        statement: {
          id: row.id,
          tenantId: row.tenantId,
          sellerName: row.orcaTenant.name,
          revision: row.revision,
          version: row.version,
          status: row.status,
          periodStart: row.periodStart,
          periodEnd: row.periodEnd,
          reviewDeadlineAt: row.reviewDeadlineAt,
          openingBalanceVnd: row.openingBalanceVnd.toFixed(0),
          closingBalanceVnd: row.closingBalanceVnd.toFixed(0),
          eligibleAmountVnd: row.eligibleAmountVnd.toFixed(0),
          approvedAmountVnd: row.approvedAmountVnd?.toFixed(0) ?? null,
        },
        lines: lines.map((line) => ({
          id: line.id,
          ledgerEntryId: line.ledgerEntryId,
          entryType: line.orcaLedgerEntry.entryType,
          amountVnd: line.includedAmountVnd.toFixed(0),
          lineStatus: line.lineStatus,
          carryForwardFromLineId: line.carryForwardFromLineId,
        })),
      };
    });
    const bytes = await payoutStatementPdf(content.statement, content.lines);
    if (bytes.length > 4 * 1024 * 1024)
      throw commercialError(
        'PAYOUT_EXPORT_LIMIT',
        'This statement exceeds the reviewed export size.',
        'BUSINESS_RULE',
      );
    return bytes;
  }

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

  /** Platform queue for ORCA Accountant: frozen statements that still wait for approval, across sellers. */
  async awaitingApproval(
    actor: AuthPrincipal,
  ): Promise<CursorPaginatedData<PayoutStatementViewDto>> {
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read'),
      async (tx) => {
        const rows = await tx.payoutStatement.findMany({
          where: {
            status: { in: ['CONFIRMED', 'AUTO_CONFIRMED'] },
            approvedAt: null,
          },
          orderBy: [{ periodEnd: 'desc' }, { id: 'desc' }],
          take: 100,
        });
        return {
          items: rows.map(view),
          pagination: { limit: 100, hasNext: false, nextCursor: null },
        };
      },
    );
  }

  /** Active sellers (id, name, slug) so the accountant can pick a seller by name. */
  async sellerDirectory(
    actor: AuthPrincipal,
  ): Promise<SellerDirectoryItemDto[]> {
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read'),
      async (tx) => {
        const rows = await tx.tenant.findMany({
          where: { status: 'ACTIVE', deletedAt: null },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          take: 500,
          select: { id: true, name: true, slug: true },
        });
        return rows.map((row) => ({
          id: row.id,
          name: row.name,
          slug: row.slug,
        }));
      },
    );
  }

  async detail(
    actor: AuthPrincipal,
    id: string,
    target?: string,
  ): Promise<PayoutStatementDetailDto> {
    const tenantId = ledgerSeller(actor, target);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        // Read one coherent review revision while finance commands take the
        // exclusive seller lock; concurrent readers can still share this lock.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${'seller-finance:' + tenantId},0))`;
        const row = await tx.payoutStatement.findFirst({
          where: { id, tenantId },
        });
        if (!row)
          throw commercialError(
            'PAYOUT_NOT_FOUND',
            'The statement is unavailable in this seller scope.',
            'NOT_FOUND',
          );
        const disputes = await tx.payoutDispute.findMany({
          where: {
            tenantId,
            status: 'OPEN',
            orcaPayoutLine: { statementId: id },
          },
          select: { orcaPayoutLine: { select: { includedAmountVnd: true } } },
        });
        let credits = new Prisma.Decimal(0);
        let debits = new Prisma.Decimal(0);
        for (const { orcaPayoutLine: line } of disputes) {
          if (line.includedAmountVnd.gt(0))
            credits = credits.plus(line.includedAmountVnd);
          else debits = debits.plus(line.includedAmountVnd.abs());
        }
        const transfer = await tx.payoutTransfer.findFirst({
          where: {
            tenantId,
            statementId: id,
            transferKind: 'WEEKLY',
            status: 'CONFIRMED',
          },
          select: {
            id: true,
            bankReference: true,
            amountVnd: true,
            confirmedAt: true,
            isLate: true,
          },
        });
        return {
          ...view(row),
          review: {
            openDisputeCount: disputes.length,
            disputedCreditsVnd: credits.toFixed(0),
            disputedDebitsVnd: debits.toFixed(0),
          },
          transfer: transfer?.confirmedAt
            ? {
                id: transfer.id,
                bankReference: transfer.bankReference,
                amountVnd: transfer.amountVnd.toFixed(0),
                confirmedAt: transfer.confirmedAt.toISOString(),
                isLate: transfer.isLate,
              }
            : null,
        };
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
                componentKey: true,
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
        const feeIds = [
          ...new Set(
            items
              .filter(
                (row) =>
                  row.orcaLedgerEntry.entryType === 'FEE' &&
                  row.orcaLedgerEntry.sourceType === 'BILLABLE_EVENT',
              )
              .map((row) => row.orcaLedgerEntry.sourceId),
          ),
        ];
        const fees = feeIds.length
          ? await tx.billableEvent.findMany({
              where: { tenantId, id: { in: feeIds } },
              select: { id: true, feeType: true },
            })
          : [];
        const feeTypeById = new Map(fees.map((fee) => [fee.id, fee.feeType]));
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
            componentKey: row.orcaLedgerEntry.componentKey,
            feeType: feeTypeById.get(row.orcaLedgerEntry.sourceId) ?? null,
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
