import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import type { CursorPaginatedData } from '@orca/shared';

import { commercialError } from '../domain/commercial.errors';
import { allocationState } from '../domain/commercial.rules';
import { billingDate } from '../domain/billing-calendar';
import { bankTransferQr } from '../domain/bank-transfer-qr';
import {
  invoicePdf,
  type InvoicePdfLedgerPosition,
} from '../domain/invoice-pdf';
import type {
  InvoiceQueryDto,
  InvoiceSummaryDto,
  InvoiceLineViewDto,
  InvoicePaymentInstructionsDto,
} from '../dto/invoice-query.dto';
import { BillingClock } from './billing-clock';

const invoiceRead = {
  id: true,
  contractId: true,
  invoiceNo: true,
  documentType: true,
  status: true,
  periodKey: true,
  issuedAt: true,
  dueOn: true,
  totalVnd: true,
  orcaPaymentObligationInvoiceId: {
    where: { status: { not: 'CANCELLED' } },
    select: {
      amountDueVnd: true,
      ledgerOffsets: { select: { amountVnd: true } },
      orcaPaymentAllocationPaymentObligationId: {
        select: {
          amountVnd: true,
          orcaPaymentTransaction: { select: { status: true } },
        },
      },
    },
  },
} satisfies Prisma.InvoiceSelect;
type InvoiceRow = Prisma.InvoiceGetPayload<{ select: typeof invoiceRead }>;

const invoiceLineRead = {
  id: true,
  lineNo: true,
  descriptionSnapshot: true,
  quantity: true,
  unit: true,
  unitPriceVnd: true,
  amountVnd: true,
  billableEventId: true,
  ledgerEntryId: true,
  orcaBillableEvent: {
    select: {
      feeType: true,
      refType: true,
      refId: true,
      eventAt: true,
      tariffVersionRef: true,
    },
  },
} satisfies Prisma.InvoiceLineSelect;
type InvoiceLineRow = Prisma.InvoiceLineGetPayload<{
  select: typeof invoiceLineRead;
}>;

@Injectable()
export class InvoiceQueryService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: BillingClock,
    @Optional() private readonly config?: ConfigService,
  ) {}

  private seller(actor: AuthPrincipal, target?: string): string {
    if (
      actor.actorScope === 'TENANT' &&
      actor.roles.includes('SELLER_OWNER') &&
      actor.tenantId
    ) {
      if (target && target !== actor.tenantId)
        throw commercialError(
          'INVOICE_SCOPE_DENIED',
          'The requested invoice is outside this seller.',
          'AUTHORIZATION',
        );
      return actor.tenantId;
    }
    if (
      actor.actorScope !== 'PLATFORM' ||
      !actor.roles.some((r) => r === 'ORCA_ADMIN' || r === 'ORCA_ACCOUNTANT')
    )
      throw commercialError(
        'INVOICE_SCOPE_DENIED',
        'Financial invoice permission is required.',
        'AUTHORIZATION',
      );
    if (!target)
      throw commercialError(
        'SELLER_TARGET_REQUIRED',
        'Choose a seller invoice resource.',
        'VALIDATION',
      );
    return target;
  }

  async list(
    actor: AuthPrincipal,
    query: InvoiceQueryDto,
  ): Promise<CursorPaginatedData<InvoiceSummaryDto>> {
    const tenantId = this.seller(actor, query.tenantId);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        const rows = await tx.invoice.findMany({
          where: {
            tenantId,
            ...(query.month ? { periodKey: query.month } : {}),
            ...(query.documentType ? { documentType: query.documentType } : {}),
          },
          select: invoiceRead,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const items = rows.slice(0, query.limit);
        return {
          items: items.map((row) => this.summary(row)),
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
  ): Promise<InvoiceSummaryDto> {
    const tenantId = this.seller(actor, target);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        const row = await tx.invoice.findFirst({
          where: { id, tenantId },
          select: invoiceRead,
        });
        if (!row)
          throw commercialError(
            'INVOICE_NOT_FOUND',
            'The invoice is unavailable in this seller scope.',
            'NOT_FOUND',
          );
        return this.summary(row);
      },
    );
  }

  async lines(
    actor: AuthPrincipal,
    id: string,
    query: InvoiceQueryDto,
  ): Promise<CursorPaginatedData<InvoiceLineViewDto>> {
    const tenantId = this.seller(actor, query.tenantId);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        if (
          !(await tx.invoice.findFirst({
            where: { id, tenantId },
            select: { id: true },
          }))
        )
          throw commercialError(
            'INVOICE_NOT_FOUND',
            'The invoice is unavailable.',
            'NOT_FOUND',
          );
        const rows = await tx.invoiceLine.findMany({
          where: { tenantId, invoiceId: id },
          orderBy: { lineNo: 'asc' },
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
          select: invoiceLineRead,
        });
        const items = rows.slice(0, query.limit);
        return {
          items: items.map((row) => this.line(row)),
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

  async paymentInstructions(
    actor: AuthPrincipal,
    id: string,
  ): Promise<InvoicePaymentInstructionsDto> {
    if (actor.actorScope !== 'TENANT' || !actor.roles.includes('SELLER_OWNER'))
      throw commercialError(
        'INVOICE_OWNER_REQUIRED',
        'Only the Seller Owner may request payment instructions.',
        'AUTHORIZATION',
      );
    const invoice = await this.detail(actor, id);
    if (!invoice.paymentRequired)
      throw commercialError(
        'INVOICE_NOT_PAYABLE',
        'This invoice has no outstanding payable obligation.',
        'BUSINESS_RULE',
      );
    const bankTransfer =
      invoice.documentType === 'ONBOARDING' || invoice.documentType === 'PLAN'
        ? bankTransferQr(
            {
              bankCode: this.config?.get<string>('SEPAY_BANK_CODE'),
              bankBin: this.config?.get<string>('SEPAY_BANK_BIN'),
              accountNumber: this.config?.get<string>('SEPAY_ACCOUNT_NUMBER'),
              accountName: this.config?.get<string>('SEPAY_ACCOUNT_NAME'),
            },
            invoice.invoiceNo,
            invoice.outstandingVnd,
          )
        : undefined;
    return {
      invoiceId: id,
      reference: invoice.invoiceNo,
      amountVnd: invoice.outstandingVnd,
      dueOn: invoice.dueOn,
      method: 'VERIFIED_BANK_TRANSFER',
      verificationRequired: true,
      ...(bankTransfer ? { bankTransfer } : {}),
    };
  }

  async pdf(
    actor: AuthPrincipal,
    id: string,
    target?: string,
  ): Promise<Buffer> {
    const tenantId = this.seller(actor, target);
    return this.pdfForNotification(
      { ...orcaDatabaseContext(actor, 'finance.read', { tenantId }), tenantId },
      id,
    );
  }

  async pdfForNotification(
    context: OrcaDatabaseContext & { tenantId: string },
    id: string,
  ): Promise<Buffer> {
    const tenantId = context.tenantId;
    const { invoice, rows, ledger } = await this.db.withOrcaActor(
      context,
      async (tx) => {
        const row = await tx.invoice.findFirst({
          where: { id, tenantId },
          select: invoiceRead,
        });
        if (!row)
          throw commercialError(
            'INVOICE_NOT_FOUND',
            'The invoice is unavailable in this seller scope.',
            'NOT_FOUND',
          );
        if (row.status !== 'ISSUED')
          throw commercialError(
            'INVOICE_PDF_NOT_ISSUED',
            'Only issued documents can be exported.',
            'BUSINESS_RULE',
          );
        const lines = await tx.invoiceLine.findMany({
          where: { tenantId, invoiceId: id },
          orderBy: { lineNo: 'asc' },
          take: 10001,
          select: invoiceLineRead,
        });
        if (lines.length > 10000)
          throw commercialError(
            'INVOICE_EXPORT_LIMIT',
            'This invoice exceeds the reviewed export limit.',
            'BUSINESS_RULE',
          );
        const invoice = this.summary(row);
        // A ledger-settled invoice is not itself payable; the copy shows what the seller owes now.
        let ledger: InvoicePdfLedgerPosition | undefined;
        if (invoice.paymentStatus === 'LEDGER') {
          const asOf = this.clock.now();
          const operating = await tx.sellerLedgerEntry.aggregate({
            where: {
              tenantId,
              accountKind: 'OPERATING',
              postedAt: { lte: asOf },
            },
            _sum: { signedAmountVnd: true },
          });
          const balance =
            operating._sum.signedAmountVnd ?? new Prisma.Decimal(0);
          ledger = {
            balanceVnd: balance.toFixed(0),
            debtVnd: Prisma.Decimal.max(0, balance.negated()).toFixed(0),
            asOf: asOf.toISOString(),
          };
        }
        return {
          invoice,
          rows: lines.map((line) => this.line(line)),
          ledger,
        };
      },
    );
    // Rendering does not need to hold a database connection or RLS transaction.
    const bytes = invoicePdf(
      invoice,
      rows,
      {
        bankCode: this.config?.get<string>('SEPAY_BANK_CODE'),
        accountNumber: this.config?.get<string>('SEPAY_ACCOUNT_NUMBER'),
        accountName: this.config?.get<string>('SEPAY_ACCOUNT_NAME'),
      },
      ledger,
    );
    if (bytes.length > 4 * 1024 * 1024)
      throw commercialError(
        'INVOICE_EXPORT_LIMIT',
        'This invoice exceeds the reviewed export size.',
        'BUSINESS_RULE',
      );
    return bytes;
  }

  private line(row: InvoiceLineRow): InvoiceLineViewDto {
    return {
      id: row.id,
      lineNo: row.lineNo,
      description: row.descriptionSnapshot,
      quantity: row.quantity.toString(),
      unit: row.unit,
      unitPriceVnd: row.unitPriceVnd.toFixed(0),
      amountVnd: row.amountVnd.toFixed(0),
      billableEventId: row.billableEventId,
      ledgerEntryId: row.ledgerEntryId,
      feeType: row.orcaBillableEvent?.feeType ?? null,
      refType: row.orcaBillableEvent?.refType ?? null,
      refId: row.orcaBillableEvent?.refId ?? null,
      eventAt: row.orcaBillableEvent?.eventAt.toISOString() ?? null,
      tariffVersionRef: row.orcaBillableEvent?.tariffVersionRef ?? null,
    };
  }

  private summary(row: InvoiceRow): InvoiceSummaryDto {
    const due = row.orcaPaymentObligationInvoiceId.reduce(
      (sum, o) => sum.plus(o.amountDueVnd),
      new Prisma.Decimal(0),
    );
    const paid = row.orcaPaymentObligationInvoiceId.reduce(
      (sum, o) =>
        sum.plus(
          o.orcaPaymentAllocationPaymentObligationId
            .filter((a) => a.orcaPaymentTransaction.status === 'VERIFIED')
            .reduce((s, a) => s.plus(a.amountVnd), new Prisma.Decimal(0))
            .plus(
              (o.ledgerOffsets ?? []).reduce(
                (s, a) => s.plus(a.amountVnd),
                new Prisma.Decimal(0),
              ),
            ),
        ),
      new Prisma.Decimal(0),
    );
    const status =
      row.documentType === 'SERVICE'
        ? 'LEDGER'
        : due.isZero() && row.totalVnd.gt(0)
          ? 'UNPAID'
          : allocationState(
              due,
              paid,
              row.dueOn,
              new Date(`${billingDate(this.clock.now())}T00:00:00Z`),
            );
    return {
      id: row.id,
      contractId: row.contractId,
      invoiceNo: row.invoiceNo,
      documentType: row.documentType,
      invoiceKind:
        row.documentType === 'PLAN' ? 'SUBSCRIPTION' : row.documentType,
      documentStatus: row.status,
      periodKey: row.periodKey,
      issuedAt: row.issuedAt?.toISOString() ?? null,
      dueOn: row.dueOn.toISOString().slice(0, 10),
      totalVnd: row.totalVnd.toFixed(0),
      paidVnd: paid.toFixed(0),
      outstandingVnd: Prisma.Decimal.max(0, due.minus(paid)).toFixed(0),
      paymentStatus: status,
      paymentRequired:
        row.status === 'ISSUED' &&
        row.documentType !== 'SERVICE' &&
        due.gt(paid),
    };
  }
}
