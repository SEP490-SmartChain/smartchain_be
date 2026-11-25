import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import { RealtimeEventBusPort } from '@orca/shared';
import { PrivateArtifactStorage } from '@orca/uploads';

import { commercialError } from '../domain/commercial.errors';
import { canonicalJson, sha256, vnd } from '../domain/commercial.rules';
import type { BankReceiptDto } from '../dto/commercial.dto';
import { activateFundedSeller } from './commercial-activation';

function accountant(actor: AuthPrincipal): void {
  if (
    actor.actorScope !== 'PLATFORM' ||
    !actor.roles.includes('ORCA_ACCOUNTANT')
  )
    throw commercialError(
      'ACCOUNTANT_REQUIRED',
      'Only an Accountant may verify a bank receipt.',
      'AUTHORIZATION',
    );
}

@Injectable()
export class BankReceiptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly artifacts: PrivateArtifactStorage,
    private readonly config: ConfigService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async uploadEvidence(
    actor: AuthPrincipal,
    tenantId: string,
    invoiceId: string,
    bytes: Uint8Array,
  ): Promise<{ evidenceKey: string; sha256: string }> {
    accountant(actor);
    if (
      bytes.length > 20 * 1024 * 1024 ||
      Buffer.from(bytes.subarray(0, 5)).toString('ascii') !== '%PDF-'
    )
      throw commercialError(
        'PDF_REQUIRED',
        'Upload the verified bank statement as a PDF under 20 MB.',
        'VALIDATION',
      );
    const invoice = await this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      (tx) =>
        tx.invoice.findFirst({
          where: { id: invoiceId, tenantId, status: 'ISSUED' },
          select: { contractId: true },
        }),
    );
    if (!invoice)
      throw commercialError(
        'INVOICE_NOT_FOUND',
        'The issued invoice is unavailable in this seller scope.',
        'NOT_FOUND',
      );
    const evidenceKey = `tenants/${tenantId}/contracts/${invoice.contractId}/bank-evidence-${randomUUID()}.pdf`;
    return {
      evidenceKey,
      sha256: await this.artifacts.putImmutable(
        evidenceKey,
        bytes,
        'application/pdf',
      ),
    };
  }

  async post(
    actor: AuthPrincipal,
    tenantId: string,
    invoiceId: string,
    input: BankReceiptDto,
  ): Promise<{
    receiptId: string;
    unallocatedVnd: string;
    serviceActivated: boolean;
  }> {
    accountant(actor);
    const merchantRef = this.config.get<string>('BANK_MERCHANT_REF')?.trim();
    if (!merchantRef?.trim())
      throw commercialError(
        'BANK_NOT_CONFIGURED',
        'Configure the receiving bank account reference before posting receipts.',
        'DEPENDENCY_UNAVAILABLE',
      );
    const bankReference = input.bankReference.trim();
    if (!bankReference)
      throw commercialError(
        'RECEIPT_REFERENCE_REQUIRED',
        'Supply the verified bank transaction reference.',
        'VALIDATION',
      );
    const receivedAt = new Date(input.receivedAt);
    if (!Number.isFinite(receivedAt.getTime()) || receivedAt > new Date())
      throw commercialError(
        'RECEIPT_DATE_INVALID',
        'Supply a valid bank date that is not in the future.',
        'VALIDATION',
      );
    const environment =
      this.config.get<string>('NODE_ENV') === 'production'
        ? 'PRODUCTION'
        : 'SANDBOX';
    const amount = vnd(input.amountVnd);
    if (!amount.greaterThan(0))
      throw commercialError(
        'INVALID_AMOUNT',
        'A verified bank receipt must have a positive amount.',
        'VALIDATION',
      );
    const payloadHash = sha256(
      canonicalJson({
        tenantId,
        invoiceId,
        bankReference: bankReference,
        amountVnd: input.amountVnd,
        evidenceKey: input.evidenceKey,
        receivedAt: receivedAt.toISOString(),
      }),
    );
    const permittedInvoice = await this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      (tx) =>
        tx.invoice.findFirst({
          where: {
            id: invoiceId,
            tenantId,
            status: 'ISSUED',
            documentType: { in: ['ONBOARDING', 'PLAN'] },
          },
          select: { contractId: true },
        }),
    );
    if (
      !permittedInvoice ||
      !new RegExp(
        `^tenants/${tenantId}/contracts/${permittedInvoice.contractId}/bank-evidence-[a-f0-9-]{36}\\.pdf$`,
      ).test(input.evidenceKey)
    )
      throw commercialError(
        'EVIDENCE_SCOPE_MISMATCH',
        'Evidence must belong to this invoice contract.',
        'AUTHORIZATION',
      );
    await this.artifacts.evidenceHash(input.evidenceKey);
    const result = await this.prisma
      .withOrcaActor(
        orcaDatabaseContext(actor, 'finance.create', { tenantId }),
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
          const invoice = await tx.invoice.findFirst({
            where: {
              id: invoiceId,
              tenantId,
              status: 'ISSUED',
              documentType: { in: ['ONBOARDING', 'PLAN'] },
            },
          });
          if (!invoice)
            throw commercialError(
              'INVOICE_NOT_FOUND',
              'The issued onboarding or subscription invoice is unavailable.',
              'NOT_FOUND',
            );
          if (
            !input.evidenceKey.startsWith(
              `tenants/${tenantId}/contracts/${invoice.contractId}/bank-evidence-`,
            )
          )
            throw commercialError(
              'EVIDENCE_SCOPE_MISMATCH',
              'Evidence must belong to this invoice contract.',
              'AUTHORIZATION',
            );
          const internalReference = `SS990-BANK:${input.operationKey}`;
          const notification = await tx.paymentNotification.findUnique({
            where: {
              provider_environment_merchantRef_externalNotificationRef: {
                provider: 'BANK',
                environment,
                merchantRef,
                externalNotificationRef: internalReference,
              },
            },
          });
          if (notification && notification.payloadHash !== payloadHash)
            throw commercialError(
              'RECEIPT_REPLAY_CONFLICT',
              'This operation reference has different payment content.',
            );
          const existing = await tx.paymentTransaction.findFirst({
            where: {
              environment,
              merchantRef,
              OR: [{ bankReference: bankReference }, { internalReference }],
            },
            include: {
              orcaPaymentAllocationPaymentTransactionId: {
                include: {
                  orcaPaymentObligation: { select: { invoiceId: true } },
                },
              },
            },
          });
          if (existing) {
            if (
              existing.tenantId !== tenantId ||
              !existing.amountVnd.equals(amount) ||
              existing.bankReference !== bankReference ||
              existing.evidenceKey !== input.evidenceKey ||
              existing.status !== 'VERIFIED' ||
              existing.orcaPaymentAllocationPaymentTransactionId.some(
                (allocation) =>
                  allocation.orcaPaymentObligation.invoiceId !== invoiceId,
              )
            )
              throw commercialError(
                'RECEIPT_REPLAY_CONFLICT',
                'This bank reference already belongs to another immutable payment effect.',
              );
            const allocated =
              existing.orcaPaymentAllocationPaymentTransactionId.reduce(
                (sum, allocation) => sum.plus(allocation.amountVnd),
                new Prisma.Decimal(0),
              );
            return {
              receiptId: existing.id,
              unallocatedVnd: existing.amountVnd.minus(allocated).toFixed(0),
              serviceActivated: await activateFundedSeller(
                tx,
                tenantId,
                new Date(),
              ),
            };
          }
          const receiptId = randomUUID();
          await tx.paymentTransaction.create({
            data: {
              id: receiptId,
              tenantId,
              provider: 'BANK',
              environment,
              merchantRef,
              internalReference,
              amountVnd: amount,
              currency: 'VND',
              status: 'VERIFIED',
              verifiedAt: new Date(),
              verifiedByPlatformUserId: actor.userId,
              bankReference: bankReference,
              evidenceKey: input.evidenceKey,
            },
          });
          await tx.paymentNotification.create({
            data: {
              provider: 'BANK',
              environment,
              merchantRef,
              externalNotificationRef: internalReference,
              paymentTransactionId: receiptId,
              authenticated: true,
              payloadHash,
              maskedPayload: {
                version: '1.0',
                tenantId,
                invoiceId,
                operationKey: input.operationKey,
                bankReferenceHash: sha256(bankReference),
              },
              receivedAt: new Date(),
              processingState: 'PROCESSED',
            },
          });
          const obligations = await tx.paymentObligation.findMany({
            where: { tenantId, invoiceId, status: { not: 'CANCELLED' } },
            orderBy: [{ purpose: 'asc' }, { id: 'asc' }],
            include: {
              ledgerOffsets: { select: { amountVnd: true } },
              orcaPaymentAllocationPaymentObligationId: {
                include: {
                  orcaPaymentTransaction: { select: { status: true } },
                },
              },
            },
          });
          let remaining = amount;
          let depositPaid = new Prisma.Decimal(0);
          for (const obligation of obligations.sort(
            (a, b) =>
              Number(a.purpose === 'DEPOSIT') - Number(b.purpose === 'DEPOSIT'),
          )) {
            await tx.$queryRaw`SELECT id FROM payment_obligations WHERE id=${obligation.id}::uuid AND tenant_id=${tenantId}::uuid FOR UPDATE`;
            const alreadyPaid =
              obligation.orcaPaymentAllocationPaymentObligationId
                .filter(
                  (allocation) =>
                    allocation.orcaPaymentTransaction.status === 'VERIFIED',
                )
                .reduce(
                  (sum, allocation) => sum.plus(allocation.amountVnd),
                  new Prisma.Decimal(0),
                )
                .plus(
                  (obligation.ledgerOffsets ?? []).reduce(
                    (sum, offset) => sum.plus(offset.amountVnd),
                    new Prisma.Decimal(0),
                  ),
                );
            const outstanding = Prisma.Decimal.max(
              obligation.amountDueVnd.minus(alreadyPaid),
              0,
            );
            const allocated = Prisma.Decimal.min(remaining, outstanding);
            if (!allocated.greaterThan(0)) continue;
            await tx.paymentAllocation.create({
              data: {
                tenantId,
                paymentTransactionId: receiptId,
                paymentObligationId: obligation.id,
                amountVnd: allocated,
                allocationReference: `${receiptId}:${obligation.id}`,
              },
            });
            await tx.paymentObligation.update({
              where: { id: obligation.id },
              data: {
                status: allocated
                  .plus(alreadyPaid)
                  .greaterThanOrEqualTo(obligation.amountDueVnd)
                  ? 'SATISFIED'
                  : 'PARTIAL',
              },
            });
            if (obligation.purpose === 'DEPOSIT')
              depositPaid = depositPaid.plus(allocated);
            remaining = remaining.minus(allocated);
          }
          for (const entry of [
            { accountKind: 'DEPOSIT' as const, amount: depositPaid },
            {
              accountKind: 'OPERATING' as const,
              amount: amount.minus(depositPaid),
            },
          ]) {
            if (entry.amount.greaterThan(0))
              await tx.sellerLedgerEntry.create({
                data: {
                  tenantId,
                  accountKind: entry.accountKind,
                  entryType: 'PAYMENT',
                  signedAmountVnd: entry.amount,
                  sourceType: 'BANK_RECEIPT',
                  sourceId: receiptId,
                  componentKey: 'RECEIPT',
                  effectiveAt: receivedAt,
                  postedAt: new Date(),
                  evidenceRef: input.evidenceKey,
                },
              });
          }
          const serviceActivated = await activateFundedSeller(
            tx,
            tenantId,
            new Date(),
          );
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                tenantId,
                ownerScope: 'TENANT',
                aggregateType: 'invoice',
                aggregateId: invoiceId,
                type: 'commercial.bank_receipt_posted',
                payload: {
                  version: '1.0',
                  receiptId,
                  invoiceId,
                  tenantId,
                  serviceActivated,
                },
              },
            ],
          });
          return {
            receiptId,
            unallocatedVnd: remaining.toFixed(0),
            serviceActivated,
          };
        },
      )
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        )
          throw commercialError(
            'RECEIPT_REPLAY_CONFLICT',
            'Another receipt already owns this immutable bank effect.',
          );
        throw error;
      });
    void this.realtime
      ?.emitDomainSignal({
        dedupKey: `bank-receipt:${result.receiptId}`,
        topic: 'commercial.bank_receipt_posted',
        tenantId,
        payload: {
          tenantId,
          invoiceId,
          receiptId: result.receiptId,
          serviceActivated: result.serviceActivated,
        },
      })
      .catch(() => undefined);
    void this.realtime?.publishWakeup('outbox_realtime').catch(() => undefined);
    if (!result.serviceActivated) {
      void this.realtime
        ?.publishWakeup('commercial_activation')
        .catch(() => undefined);
    }
    return result;
  }
}
