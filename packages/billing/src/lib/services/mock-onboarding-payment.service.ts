import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import { RealtimeEventBusPort } from '@orca/shared';

import { commercialError } from '../domain/commercial.errors';
import { activateFundedSeller } from './commercial-activation';

export function mockPaymentsEnabled(config: ConfigService): boolean {
  const enabled = config.get<boolean | string>(
    'COMMERCIAL_MOCK_PAYMENTS_ENABLED',
  );
  return enabled === true || enabled === 'true';
}

export interface MockPaymentResult {
  readonly contractId: string;
  readonly serviceStatus: string;
  readonly serviceVersion: number;
}

/** Demo receipts are visibly MOCK/SANDBOX and never pretend to be bank evidence. */
@Injectable()
export class MockOnboardingPaymentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async pay(
    actor: AuthPrincipal,
    contractId: string,
  ): Promise<MockPaymentResult> {
    if (!mockPaymentsEnabled(this.config))
      throw commercialError(
        'MOCK_PAYMENT_DISABLED',
        'Mock payments are disabled in this environment.',
        'AUTHORIZATION',
      );
    const context = orcaDatabaseContext(actor, 'demo_payment.create');
    const tenantId = actor.tenantId;
    if (!tenantId)
      throw commercialError(
        'OWNER_REQUIRED',
        'A current Seller Owner is required.',
        'AUTHORIZATION',
      );
    const result = await this.prisma.withOrcaActor(context, async (tx) => {
      // The context stays authenticated as the Owner. No platform impersonation or RLS bypass.
      await tx.$queryRaw`SELECT set_config('app.demo_payment_contract', ${contractId}, true)`;
      await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId } });
      if (
        !tenant ||
        tenant.deletedAt ||
        tenant.status !== 'ACTIVE' ||
        !['PENDING_ACTIVATION', 'ACTIVE'].includes(tenant.serviceStatus)
      )
        throw commercialError(
          'MOCK_PAYMENT_STATE_INVALID',
          'Mock payment cannot reactivate a suspended or closed seller.',
        );
      const now = new Date();
      const contract = await tx.sellerContract.findFirst({
        where: {
          id: contractId,
          tenantId,
          status: { in: ['ACCEPTED', 'CONFIRMED'] },
          effectiveFrom: { lte: now },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
        },
      });
      if (tenant.currentContractId !== contractId || !contract)
        throw commercialError(
          'CONTRACT_NOT_ACCEPTED',
          'Mock payment requires the signed current contract.',
          'BUSINESS_RULE',
        );
      const invoice = await tx.invoice.findFirst({
        where: {
          tenantId,
          contractId,
          documentType: 'ONBOARDING',
          status: 'ISSUED',
          periodKey: `INITIAL:${contractId}`,
        },
      });
      if (!invoice)
        throw commercialError(
          'MOCK_INVOICE_NOT_READY',
          'The initial invoice is still being prepared. Refresh and retry.',
        );
      const obligations = await tx.paymentObligation.findMany({
        where: {
          tenantId,
          contractId,
          invoiceId: invoice.id,
          periodKey: `INITIAL:${contractId}`,
          purpose: { in: ['PLAN_FEE', 'DEPOSIT'] },
          status: { not: 'CANCELLED' },
        },
        include: {
          orcaPaymentAllocationPaymentObligationId: {
            include: { orcaPaymentTransaction: { select: { status: true } } },
          },
        },
        orderBy: { id: 'asc' },
      });
      const outstanding = obligations.map((obligation) => ({
        obligation,
        amount: Prisma.Decimal.max(
          0,
          obligation.amountDueVnd.minus(
            obligation.orcaPaymentAllocationPaymentObligationId
              .filter(
                (item) => item.orcaPaymentTransaction.status === 'VERIFIED',
              )
              .reduce(
                (sum, item) => sum.plus(item.amountVnd),
                new Prisma.Decimal(0),
              ),
          ),
        ),
      }));
      const amount = outstanding.reduce(
        (sum, item) => sum.plus(item.amount),
        new Prisma.Decimal(0),
      );
      if (amount.greaterThan(0)) {
        const receiptId = randomUUID();
        const reference = `MOCK-ONBOARDING:${contractId}`;
        await tx.paymentTransaction.create({
          data: {
            id: receiptId,
            tenantId,
            provider: 'MOCK',
            environment: 'SANDBOX',
            merchantRef: 'ORCA-DEMO',
            internalReference: reference,
            providerTransactionId: reference,
            amountVnd: amount,
            currency: 'VND',
            status: 'VERIFIED',
            verifiedAt: now,
            evidenceKey: `mock:${contractId}`,
          },
        });
        for (const item of outstanding) {
          if (!item.amount.greaterThan(0)) continue;
          await tx.paymentAllocation.create({
            data: {
              tenantId,
              paymentTransactionId: receiptId,
              paymentObligationId: item.obligation.id,
              amountVnd: item.amount,
              allocationReference: `${reference}:${item.obligation.id}`,
            },
          });
          await tx.paymentObligation.update({
            where: { id: item.obligation.id },
            data: { status: 'SATISFIED' },
          });
          await tx.sellerLedgerEntry.create({
            data: {
              tenantId,
              accountKind:
                item.obligation.purpose === 'DEPOSIT' ? 'DEPOSIT' : 'OPERATING',
              entryType: 'PAYMENT',
              signedAmountVnd: item.amount,
              sourceType: 'MOCK_ONBOARDING',
              sourceId: receiptId,
              componentKey: item.obligation.purpose,
              effectiveAt: now,
              postedAt: now,
              evidenceRef: `mock:${contractId}`,
            },
          });
        }
        await tx.outboxEvent.createMany({
          data: [
            {
              id: randomUUID(),
              tenantId,
              ownerScope: 'TENANT',
              aggregateType: 'contract',
              aggregateId: contractId,
              type: 'commercial.mock_payment_posted',
              payload: {
                version: '1.0',
                tenantId,
                contractId,
                receiptId,
                actorUserId: actor.userId,
                environment: 'SANDBOX',
              },
            },
          ],
        });
      }
      await activateFundedSeller(tx, tenantId, now);
      const updated = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { serviceStatus: true, serviceVersion: true },
      });
      if (updated.serviceStatus !== 'ACTIVE')
        throw commercialError(
          'MOCK_PAYMENT_ACTIVATION_FAILED',
          'The current contract or verified Owner is not eligible for activation.',
        );
      return { contractId, ...updated };
    });
    void this.realtime
      ?.emitDomainSignal({
        dedupKey: `mock-payment:${tenantId}:${contractId}:${result.serviceVersion}`,
        topic: 'commercial.mock_payment_posted',
        tenantId,
        payload: {
          tenantId,
          contractId,
          serviceStatus: result.serviceStatus,
        },
      })
      .catch(() => undefined);
    void this.realtime?.publishWakeup('outbox_realtime').catch(() => undefined);
    return result;
  }
}
