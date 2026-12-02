import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';

import { bankTransferQr } from '../domain/bank-transfer-qr';
import { commercialError } from '../domain/commercial.errors';
import type {
  DebtPaymentDto,
  DebtPaymentLineDto,
} from '../dto/debt-payment.dto';

type BillRow = {
  id: string;
  reference: string;
  status: Exclude<DebtPaymentDto['status'], 'CLEAR'>;
  amount_vnd: string;
  current_debt_vnd: string;
  created_at: Date;
  receipt_id: string | null;
  lines: DebtPaymentLineDto[];
};

function ownerContext(actor: AuthPrincipal) {
  if (
    actor.actorScope !== 'TENANT' ||
    !actor.roles.includes('SELLER_OWNER') ||
    !actor.tenantId
  )
    throw commercialError(
      'DEBT_PAYMENT_OWNER_REQUIRED',
      'Only the Seller Owner can view or request payment of their operating debt.',
      'AUTHORIZATION',
    );
  return {
    ...orcaDatabaseContext(actor, 'finance.read', { tenantId: actor.tenantId }),
    tenantId: actor.tenantId,
  };
}

@Injectable()
export class DebtPaymentService {
  constructor(
    private readonly db: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async create(
    actor: AuthPrincipal,
    operationKey: string,
  ): Promise<DebtPaymentDto> {
    const context = ownerContext(actor);
    return this.db.withOrcaActor(context, async (tx) => {
      const [result] = await tx.$queryRaw<
        { id: string | null }[]
      >`SELECT public.orca_create_debt_payment(${context.tenantId}::uuid,${operationKey}::uuid) AS id`;
      if (!result) throw new Error('Missing debt payment request result.');
      if (result.id === null) {
        const [balance] = await tx.$queryRaw<{ current_debt_vnd: string }[]>`
          SELECT ${this.outstanding(context.tenantId)} AS current_debt_vnd`;
        if (!balance) throw new Error('Missing current debt result.');
        return {
          id: null,
          status: balance.current_debt_vnd === '0' ? 'CLEAR' : 'SUPERSEDED',
          reference: null,
          amountVnd: '0',
          currentDebtVnd: balance.current_debt_vnd,
          createdAt: null,
          receiptId: null,
          lines: [],
        };
      }
      return this.requireBill(await this.read(tx, context.tenantId, result.id));
    });
  }

  latest(actor: AuthPrincipal): Promise<DebtPaymentDto | null> {
    const context = ownerContext(actor);
    return this.db.withOrcaActor(context, (tx) =>
      this.read(tx, context.tenantId),
    );
  }

  async get(actor: AuthPrincipal, id: string): Promise<DebtPaymentDto> {
    const context = ownerContext(actor);
    return this.db.withOrcaActor(context, async (tx) =>
      this.requireBill(await this.read(tx, context.tenantId, id)),
    );
  }

  private requireBill(bill: DebtPaymentDto | null) {
    if (!bill)
      throw commercialError(
        'DEBT_PAYMENT_NOT_FOUND',
        'The debt payment request is unavailable.',
        'NOT_FOUND',
      );
    return bill;
  }

  private outstanding(tenantId: string) {
    return Prisma.sql`(SELECT greatest(0, -coalesce(sum(signed_amount_vnd),0))::text
      FROM seller_ledger_entries WHERE tenant_id=${tenantId}::uuid
        AND account_kind='OPERATING' AND posted_at<=statement_timestamp())`;
  }

  private async read(
    tx: Prisma.TransactionClient,
    tenantId: string,
    id?: string,
  ): Promise<DebtPaymentDto | null> {
    const filter = id ? Prisma.sql`AND id = ${id}::uuid` : Prisma.empty;
    // Read the bill and current debt from the same database snapshot. A changed
    // allocation invalidates an old QR even if the total debt is unchanged.
    const [row] = await tx.$queryRaw<BillRow[]>`
      WITH bill AS (
        SELECT * FROM seller_debt_payments WHERE tenant_id = ${tenantId}::uuid ${filter}
        ORDER BY CASE status WHEN 'REVIEW' THEN 0 WHEN 'PENDING' THEN 1
                      WHEN 'POSTED' THEN 2 ELSE 3 END, created_at DESC, id DESC LIMIT 1
      )
      SELECT bill.id,
        coalesce((SELECT source.reference FROM seller_debt_payments source
          WHERE source.id=bill.source_payment_id AND source.tenant_id=bill.tenant_id), bill.reference) AS reference,
        receipt_id, created_at,
        CASE WHEN status='PENDING' AND NOT public.orca_debt_payment_current(bill.id) THEN 'SUPERSEDED' ELSE status END AS status,
        (CASE WHEN status='POSTED' THEN posted_amount_vnd ELSE amount_vnd END)::text AS amount_vnd,
        CASE WHEN status='POSTED' THEN posted_lines ELSE lines END AS lines,
        ${this.outstanding(tenantId)} AS current_debt_vnd
      FROM bill`;
    if (!row) return null;
    const bankTransfer =
      row.status === 'PENDING'
        ? bankTransferQr(
            {
              bankCode: this.config.get<string>('SEPAY_BANK_CODE'),
              bankBin: this.config.get<string>('SEPAY_BANK_BIN'),
              accountNumber: this.config.get<string>('SEPAY_ACCOUNT_NUMBER'),
              accountName: this.config.get<string>('SEPAY_ACCOUNT_NAME'),
            },
            row.reference,
            row.amount_vnd,
          )
        : undefined;
    return {
      id: row.id,
      status: row.status,
      reference: row.reference,
      amountVnd: row.amount_vnd,
      currentDebtVnd: row.current_debt_vnd,
      createdAt: row.created_at.toISOString(),
      receiptId: row.receipt_id,
      lines: row.lines,
      ...(bankTransfer ? { bankTransfer } : {}),
    };
  }
}
