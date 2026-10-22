import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';

import { commercialError } from '../domain/commercial.errors';
import { canonicalJson, sha256, vnd } from '../domain/commercial.rules';
import type {
  CloseoutOffsetCommandDto,
  CloseoutRefundCommandDto,
  CloseoutSummaryDto,
  CloseoutMutationDto,
} from '../dto/closeout.dto';
import { BillingClock } from './billing-clock';
import {
  assertFinalObligations,
  closeoutReadiness,
} from './closeout-readiness';
import { ledgerSeller } from './ledger-query.service';

function requireAccountant(actor: AuthPrincipal): void {
  if (
    actor.actorScope !== 'PLATFORM' ||
    !actor.roles.includes('ORCA_ACCOUNTANT')
  )
    throw commercialError(
      'ACCOUNTANT_REQUIRED',
      'Only Accountant may approve evidenced closeout settlement.',
      'AUTHORIZATION',
    );
}

@Injectable()
export class CloseoutSettlementService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: BillingClock,
    private readonly artifacts: PrivateArtifactStorage,
  ) {}

  async summary(
    actor: AuthPrincipal,
    target?: string,
  ): Promise<CloseoutSummaryDto> {
    const tenantId = ledgerSeller(actor, target);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-finance:' + tenantId},0))`;
        await PrismaService.applyOrcaContext(
          tx,
          orcaDatabaseContext(actor, 'contract.read', { tenantId }),
        );
        const tenant = await tx.tenant.findUnique({
          where: { id: tenantId },
          select: { currentContractId: true, serviceStatus: true },
        });
        const contract = tenant?.currentContractId
          ? await tx.sellerContract.findFirst({
              where: { id: tenant.currentContractId, tenantId },
              select: {
                id: true,
                version: true,
                status: true,
                closureRequestedAt: true,
              },
            })
          : null;
        await PrismaService.applyOrcaContext(
          tx,
          orcaDatabaseContext(actor, 'finance.read', { tenantId }),
        );
        const state = await closeoutReadiness(tx, tenantId);
        const isTerminating =
          contract?.status === 'TERMINATING' &&
          Boolean(contract.closureRequestedAt) &&
          tenant?.serviceStatus === 'SUSPENDED';
        const blockers = [
          !isTerminating && 'CLOSEOUT_NOT_REQUESTED',
          state.has_stock && 'STOCK',
          state.has_work && 'WORK',
          state.has_disputes && 'DISPUTES',
          state.has_pending_finance && 'PENDING_FINANCE',
          state.has_unpaid_obligations && 'UNPAID_OBLIGATIONS',
          state.has_open_statements && 'STATEMENTS',
          state.operating_vnd.lt(0) && 'DEBT',
        ].filter((value): value is string => typeof value === 'string');
        return {
          contractId: contract?.id ?? null,
          contractVersion: contract?.version ?? null,
          isTerminating,
          operatingBalanceVnd: state.operating_vnd.toFixed(0),
          depositBalanceVnd: state.deposit_vnd.toFixed(0),
          debtVnd: Prisma.Decimal.max(0, state.operating_vnd.negated()).toFixed(
            0,
          ),
          refundableVnd: blockers.length
            ? '0'
            : Prisma.Decimal.max(
                0,
                state.operating_vnd.plus(state.deposit_vnd),
              ).toFixed(0),
          blockers,
        };
      },
    );
  }

  async uploadEvidence(
    actor: AuthPrincipal,
    target: string | undefined,
    bytes: Uint8Array,
  ): Promise<{ evidenceKey: string; sha256: string }> {
    requireAccountant(actor);
    const tenantId = ledgerSeller(actor, target);
    if (
      !bytes.length ||
      bytes.length > 20 * 1024 * 1024 ||
      Buffer.from(bytes.subarray(0, 5)).toString('ascii') !== '%PDF-'
    )
      throw commercialError(
        'PDF_REQUIRED',
        'Upload closeout approval or transfer evidence as a PDF under 20 MB.',
        'VALIDATION',
      );
    const state = await this.summary(actor, tenantId);
    if (!state.isTerminating || !state.contractId)
      throw commercialError(
        'CLOSURE_STALE',
        'Request closure of the current contract before settling the deposit.',
      );
    const evidenceKey = `tenants/${tenantId}/contracts/${state.contractId}/closeout-${randomUUID()}.pdf`;
    return {
      evidenceKey,
      sha256: await this.artifacts.putImmutable(
        evidenceKey,
        bytes,
        'application/pdf',
      ),
    };
  }

  async offset(
    actor: AuthPrincipal,
    target: string | undefined,
    command: CloseoutOffsetCommandDto,
  ): Promise<CloseoutMutationDto> {
    return this.settle(actor, target, command, 'OFFSET');
  }
  async refund(
    actor: AuthPrincipal,
    target: string | undefined,
    command: CloseoutRefundCommandDto,
  ): Promise<CloseoutMutationDto> {
    requireAccountant(actor);
    const date = new Date(command.transferredAt);
    if (
      !Number.isFinite(date.getTime()) ||
      !/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
        command.transferredAt,
      )
    )
      throw commercialError(
        'CLOSEOUT_REFUND_INVALID',
        'Supply the actual closeout transfer time with timezone.',
        'VALIDATION',
      );
    return this.settle(actor, target, command, 'REFUND', {
      bankReference: command.bankReference.trim(),
      transferredAt: date,
    });
  }

  private async settle(
    actor: AuthPrincipal,
    target: string | undefined,
    command: CloseoutOffsetCommandDto,
    kind: 'OFFSET' | 'REFUND',
    bank?: { bankReference: string; transferredAt: Date },
  ): Promise<CloseoutMutationDto> {
    requireAccountant(actor);
    const tenantId = ledgerSeller(actor, target),
      amount = vnd(command.amountVnd),
      reason = command.reason.trim();
    if (
      !amount.gt(0) ||
      reason.length < 5 ||
      !new RegExp(
        `^tenants/${tenantId}/contracts/${command.contractId}/closeout-[a-f0-9-]{36}\\.pdf$`,
      ).test(command.evidenceKey)
    )
      throw commercialError(
        'CLOSEOUT_EVIDENCE_INVALID',
        'Use server-uploaded closeout evidence and a reason for this seller contract.',
        'VALIDATION',
      );
    const payload = {
      tenantId,
      contractId: command.contractId,
      contractVersion: command.expectedVersion,
      actorId: actor.userId,
      kind,
      amountVnd: amount.toFixed(0),
      reason,
      evidenceKey: command.evidenceKey,
      ...(bank
        ? {
            bankReference: bank.bankReference,
            transferredAt: bank.transferredAt.toISOString(),
          }
        : {}),
    };
    const requestHash = sha256(canonicalJson(payload));
    const old = await this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      (tx) =>
        tx.payoutOperation.findUnique({
          where: {
            tenantId_reference: { tenantId, reference: command.operationKey },
          },
          select: { id: true },
        }),
    );
    if (!old) await this.artifacts.evidenceHash(command.evidenceKey);
    return this.db
      .withOrcaActor(
        orcaDatabaseContext(actor, 'finance.create', { tenantId }),
        async (tx) => {
          // Shared lock order with verified receipts and contract lifecycle: seller row, then finance.
          await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-finance:' + tenantId},0))`;
          const prior = await tx.payoutOperation.findUnique({
            where: {
              tenantId_reference: { tenantId, reference: command.operationKey },
            },
          });
          if (prior) {
            if (prior.kind !== kind || prior.requestHash !== requestHash)
              throw commercialError(
                'PAYOUT_OPERATION_CONFLICT',
                'The closeout operation has different approved content.',
              );
            const result = prior.result;
            if (
              !result ||
              typeof result !== 'object' ||
              Array.isArray(result) ||
              typeof result['contractId'] !== 'string' ||
              typeof result['status'] !== 'string' ||
              typeof result['operatingBalanceVnd'] !== 'string' ||
              typeof result['depositBalanceVnd'] !== 'string' ||
              !Array.isArray(result['entryIds']) ||
              !result['entryIds'].every((value) => typeof value === 'string')
            )
              throw commercialError(
                'PAYOUT_OPERATION_INVALID',
                'Reconcile the stored closeout receipt.',
              );
            return {
              contractId: result['contractId'],
              status: result['status'],
              operatingBalanceVnd: result['operatingBalanceVnd'],
              depositBalanceVnd: result['depositBalanceVnd'],
              entryIds: result['entryIds'],
              ...(typeof result['transferId'] === 'string'
                ? { transferId: result['transferId'] }
                : {}),
            };
          }
          const tenant = await tx.tenant.findUnique({
            where: { id: tenantId },
            select: { currentContractId: true, serviceStatus: true },
          });
          const contract = await tx.sellerContract.findFirst({
            where: { id: command.contractId, tenantId },
          });
          if (
            !contract ||
            tenant?.currentContractId !== contract.id ||
            tenant.serviceStatus !== 'SUSPENDED' ||
            contract.status !== 'TERMINATING' ||
            !contract.closureRequestedAt ||
            contract.version !== command.expectedVersion
          )
            throw commercialError(
              'CLOSURE_STALE',
              'Refresh the current requested closeout and version.',
            );
          const state = await closeoutReadiness(tx, tenantId),
            now = this.clock.now(),
            entryIds: string[] = [];
          let transferId: string | undefined;
          let operating = state.operating_vnd,
            deposit = state.deposit_vnd;
          if (kind === 'OFFSET') {
            if (
              !operating.lt(0) ||
              amount.gt(operating.negated()) ||
              amount.gt(deposit)
            )
              throw commercialError(
                'CLOSEOUT_OFFSET_EXCEEDED',
                'Offset only the current verified debt up to the separate deposit balance.',
                'BUSINESS_RULE',
              );
            let operatingEntryId = '';
            for (const account of ['DEPOSIT', 'OPERATING'] as const) {
              const id = randomUUID();
              entryIds.push(id);
              if (account === 'OPERATING') operatingEntryId = id;
              await tx.sellerLedgerEntry.create({
                data: {
                  id,
                  tenantId,
                  accountKind: account,
                  entryType: 'DEPOSIT_OFFSET',
                  signedAmountVnd:
                    account === 'DEPOSIT' ? amount.negated() : amount,
                  sourceType: 'CLOSEOUT_OFFSET',
                  sourceId: command.operationKey,
                  componentKey: account,
                  evidenceRef: command.evidenceKey,
                  effectiveAt: now,
                  postedAt: now,
                },
              });
            }
            const obligations = await tx.paymentObligation.findMany({
              where: {
                tenantId,
                purpose: { not: 'DEPOSIT' },
                status: { not: 'CANCELLED' },
              },
              orderBy: [{ dueOn: 'asc' }, { id: 'asc' }],
              include: {
                ledgerOffsets: true,
                orcaPaymentAllocationPaymentObligationId: {
                  include: {
                    orcaPaymentTransaction: { select: { status: true } },
                  },
                },
              },
            });
            let remaining = amount;
            for (const obligation of obligations) {
              if (remaining.isZero()) break;
              const paid = obligation.orcaPaymentAllocationPaymentObligationId
                .filter((a) => a.orcaPaymentTransaction.status === 'VERIFIED')
                .reduce(
                  (sum, a) => sum.plus(a.amountVnd),
                  new Prisma.Decimal(0),
                )
                .plus(
                  obligation.ledgerOffsets.reduce(
                    (sum, a) => sum.plus(a.amountVnd),
                    new Prisma.Decimal(0),
                  ),
                );
              const applied = Prisma.Decimal.min(
                remaining,
                Prisma.Decimal.max(0, obligation.amountDueVnd.minus(paid)),
              );
              if (!applied.gt(0)) continue;
              await tx.ledgerObligationOffset.create({
                data: {
                  id: randomUUID(),
                  tenantId,
                  paymentObligationId: obligation.id,
                  ledgerEntryId: operatingEntryId,
                  amountVnd: applied,
                },
              });
              await tx.paymentObligation.update({
                where: { id: obligation.id },
                data: {
                  status: paid.plus(applied).gte(obligation.amountDueVnd)
                    ? 'SATISFIED'
                    : 'PARTIAL',
                },
              });
              remaining = remaining.minus(applied);
            }
            operating = operating.plus(amount);
            deposit = deposit.minus(amount);
          } else {
            assertFinalObligations(state);
            if (
              !bank ||
              bank.bankReference.length < 3 ||
              bank.transferredAt > now ||
              bank.transferredAt < contract.closureRequestedAt ||
              operating.lt(0) ||
              deposit.lt(0) ||
              !amount.eq(operating.plus(deposit))
            )
              throw commercialError(
                'CLOSEOUT_REFUND_INVALID',
                'Record the exact final balances and actual completed closeout transfer.',
                'VALIDATION',
              );
            if (
              await tx.payoutTransfer.findUnique({
                where: {
                  bankSourceNamespace_bankReference: {
                    bankSourceNamespace: 'ORCA_MANUAL_BANK',
                    bankReference: bank.bankReference,
                  },
                },
              })
            )
              throw commercialError(
                'PAYOUT_BANK_REFERENCE_CONFLICT',
                'This actual bank transfer has already been recorded.',
              );
            transferId = randomUUID();
            await tx.payoutTransfer.create({
              data: {
                id: transferId,
                tenantId,
                transferKind: 'CLOSEOUT',
                bankSourceNamespace: 'ORCA_MANUAL_BANK',
                bankReference: bank.bankReference,
                amountVnd: amount,
                status: 'CONFIRMED',
                confirmedByPlatformUserId: actor.userId,
                confirmedAt: bank.transferredAt,
                evidenceKey: command.evidenceKey,
                requestHash,
              },
            });
            for (const account of ['OPERATING', 'DEPOSIT'] as const) {
              const value = account === 'OPERATING' ? operating : deposit;
              if (value.isZero()) continue;
              const id = randomUUID();
              entryIds.push(id);
              await tx.sellerLedgerEntry.create({
                data: {
                  id,
                  tenantId,
                  accountKind: account,
                  entryType:
                    account === 'OPERATING' ? 'PAYOUT' : 'DEPOSIT_REFUND',
                  signedAmountVnd: value.negated(),
                  sourceType: 'CLOSEOUT_TRANSFER',
                  sourceId: transferId,
                  componentKey: account,
                  evidenceRef: command.evidenceKey,
                  effectiveAt: bank.transferredAt,
                  postedAt: now,
                },
              });
            }
            operating = new Prisma.Decimal(0);
            deposit = new Prisma.Decimal(0);
          }
          const result: CloseoutMutationDto = {
            contractId: contract.id,
            status: kind === 'OFFSET' ? 'OFFSET_RECORDED' : 'REFUNDED',
            operatingBalanceVnd: operating.toFixed(0),
            depositBalanceVnd: deposit.toFixed(0),
            entryIds,
            ...(transferId ? { transferId } : {}),
          };
          await tx.payoutOperation.create({
            data: {
              id: randomUUID(),
              tenantId,
              reference: command.operationKey,
              kind,
              requestHash,
              result: { ...result },
            },
          });
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                tenantId,
                ownerScope: 'TENANT',
                aggregateType: 'contract',
                aggregateId: contract.id,
                type:
                  kind === 'OFFSET'
                    ? 'commercial.deposit_offset'
                    : 'commercial.closeout_refunded',
                schemaVersion: 1,
                payload: {
                  version: '1.0',
                  ...payload,
                  operationKey: command.operationKey,
                  entryIds,
                  ...(transferId ? { transferId } : {}),
                },
              },
            ],
          });
          return result;
        },
      )
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        )
          throw commercialError(
            'PAYOUT_BANK_REFERENCE_CONFLICT',
            'This bank or closeout reference is already recorded.',
          );
        throw error;
      });
  }
}
