import { Inject, Injectable, Optional } from '@nestjs/common';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import { RealtimeEventBusPort } from '@orca/shared';

import type { DebtPaymentMatchResultDto } from '../dto/debt-payment.dto';
import { commercialError } from '../domain/commercial.errors';

export interface UnmatchedSepayTransfer {
  readonly id: string;
  readonly environment: string;
  readonly externalRef: string;
  readonly amountVnd: string;
  readonly content: string | null;
  readonly code: string | null;
  readonly gateway: string | null;
  readonly transactionDate: string | null;
  readonly receivedAt: string;
}

export interface UnmatchedSepayPage {
  readonly items: readonly UnmatchedSepayTransfer[];
  readonly pagination: {
    readonly limit: number;
    readonly hasNext: boolean;
    readonly nextCursor: string | null;
  };
}

export interface SepayManualMatchResult {
  readonly receiptId: string;
  readonly tenantId: string;
  readonly invoiceId: string;
  readonly amountVnd: string;
  readonly unallocatedVnd: string;
}

interface UnmatchedRow {
  readonly id: string;
  readonly environment: string;
  readonly external_ref: string;
  readonly amount_vnd: string;
  readonly content: string | null;
  readonly code: string | null;
  readonly gateway: string | null;
  readonly transaction_date: string | null;
  readonly received_at: Date;
}

function accountant(actor: AuthPrincipal): void {
  if (
    actor.actorScope !== 'PLATFORM' ||
    !actor.roles.includes('ORCA_ACCOUNTANT')
  )
    throw commercialError(
      'ACCOUNTANT_REQUIRED',
      'Only an Accountant may review unmatched bank transfers.',
      'AUTHORIZATION',
    );
}

function matchError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : '';
  if (message.includes('PAYMENT_EVIDENCE_NOT_FOUND'))
    return commercialError(
      'PAYMENT_EVIDENCE_NOT_FOUND',
      'The bank transfer is unavailable.',
      'NOT_FOUND',
    );
  if (message.includes('PAYMENT_EVIDENCE_ALREADY_POSTED'))
    return commercialError(
      'PAYMENT_EVIDENCE_ALREADY_POSTED',
      'This bank transfer has already been posted.',
    );
  if (message.includes('PAYMENT_EVIDENCE_NOT_VERIFIED'))
    return commercialError(
      'PAYMENT_EVIDENCE_NOT_VERIFIED',
      'Only verified bank transfers can be matched.',
      'BUSINESS_RULE',
    );
  if (message.includes('INVOICE_NOT_FOUND'))
    return commercialError(
      'INVOICE_NOT_FOUND',
      'Select an issued invoice.',
      'NOT_FOUND',
    );

  if (message.includes('DEBT_PAYMENT_NOT_FOUND'))
    return commercialError(
      'DEBT_PAYMENT_NOT_FOUND',
      'The debt payment reference is unavailable.',
      'NOT_FOUND',
    );
  if (message.includes('DEBT_PAYMENT_REFERENCE_CONFLICT'))
    return commercialError(
      'DEBT_PAYMENT_REFERENCE_CONFLICT',
      'The verified bank evidence cannot be matched to the selected debt payment.',
      'BUSINESS_RULE',
    );
  return error;
}

/**
 * UC-127 for SePay: the Accountant reviews UNMATCHED evidence (verified, no receipt) and matches it
 * to an issued invoice. Both operations are SQL functions that re-check the Accountant role and
 * post the receipt, allocations, ledger and activation event exactly once.
 */
@Injectable()
export class SepayReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async listUnmatched(
    actor: AuthPrincipal,
    limit: number,
    before: string | undefined,
  ): Promise<UnmatchedSepayPage> {
    accountant(actor);
    const cursor = before ? new Date(before) : null;
    if (cursor && !Number.isFinite(cursor.getTime()))
      throw commercialError(
        'INVALID_CURSOR',
        'The page cursor is invalid.',
        'VALIDATION',
      );
    const rows = await this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read'),
      (tx) =>
        tx.$queryRaw<
          UnmatchedRow[]
        >`SELECT * FROM orca_sepay_unmatched(${limit + 1}::integer, ${cursor}::timestamptz)`,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => ({
        id: row.id,
        environment: row.environment,
        externalRef: row.external_ref,
        amountVnd: row.amount_vnd,
        content: row.content,
        code: row.code,
        gateway: row.gateway,
        transactionDate: row.transaction_date,
        receivedAt: row.received_at.toISOString(),
      })),
      pagination: {
        limit,
        hasNext: rows.length > limit,
        nextCursor:
          rows.length > limit && last ? last.received_at.toISOString() : null,
      },
    };
  }

  async matchDebt(
    actor: AuthPrincipal,
    notificationId: string,
    reference: string,
  ): Promise<DebtPaymentMatchResultDto> {
    accountant(actor);
    let result: DebtPaymentMatchResultDto | undefined;
    try {
      const rows = await this.prisma.withOrcaActor(
        orcaDatabaseContext(actor, 'finance.create'),
        (tx) =>
          tx.$queryRaw<
            { result: DebtPaymentMatchResultDto }[]
          >`SELECT public.orca_sepay_match_debt(${notificationId}::uuid, ${reference}) AS result`,
      );
      result = rows[0]?.result;
    } catch (error) {
      throw matchError(error);
    }
    if (!result)
      throw commercialError(
        'SEPAY_MATCH_FAILED',
        'The transfer could not be matched.',
        'DEPENDENCY_UNAVAILABLE',
      );
    void this.realtime
      ?.emitDomainSignal({
        dedupKey: `sepay-manual-match:${result.receiptId}`,
        topic: 'commercial.payment_posted',
        tenantId: result.tenantId,
        payload: {
          tenantId: result.tenantId,
          debtPaymentId: result.debtPaymentId,
          receiptId: result.receiptId,
          amountVnd: result.amountVnd,
        },
      })
      .catch(() => undefined);
    void this.realtime?.publishWakeup('outbox_realtime').catch(() => undefined);
    return result;
  }

  async match(
    actor: AuthPrincipal,
    notificationId: string,
    invoiceNo: string,
  ): Promise<SepayManualMatchResult> {
    accountant(actor);
    try {
      const rows = await this.prisma.withOrcaActor(
        orcaDatabaseContext(actor, 'finance.create'),
        (tx) =>
          tx.$queryRaw<
            { result: SepayManualMatchResult }[]
          >`SELECT orca_sepay_manual_match(${notificationId}::uuid, ${invoiceNo}) AS result`,
      );
      const result = rows[0]?.result;
      if (!result)
        throw commercialError(
          'SEPAY_MATCH_FAILED',
          'The transfer could not be matched.',
          'DEPENDENCY_UNAVAILABLE',
        );
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `sepay-manual-match:${result.receiptId}`,
          topic: 'commercial.payment_posted',
          tenantId: result.tenantId,
          payload: {
            tenantId: result.tenantId,
            invoiceId: result.invoiceId,
            receiptId: result.receiptId,
            amountVnd: result.amountVnd,
            invoiceNumber: invoiceNo,
          },
        })
        .catch(() => undefined);
      void this.realtime
        ?.publishWakeup('commercial_activation')
        .catch(() => undefined);
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
      return result;
    } catch (error) {
      throw matchError(error);
    }
  }
}
