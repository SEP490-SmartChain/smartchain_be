import { ConfigService } from '@nestjs/config';
import { Prisma, type Prisma as PrismaTypes } from '@prisma/client';

import { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';

import {
  MockOnboardingPaymentService,
  mockPaymentsEnabled,
} from './mock-onboarding-payment.service';

const tenantId = '99000001-0000-4000-8000-000000000001';
const contractId = '99000002-0000-4000-8000-000000000001';
const owner: AuthPrincipal = {
  userId: contractId,
  tenantId,
  sessionId: contractId,
  actorScope: 'TENANT',
  roles: ['SELLER_OWNER'],
  permissions: [],
  email: 'demo@example.test',
  fullName: 'Synthetic Owner',
  phone: null,
  avatarUrl: null,
};
function fixture(environment = 'test', enabled = true) {
  const tenant = {
    status: 'ACTIVE',
    serviceStatus: 'PENDING_ACTIVATION',
    currentContractId: contractId,
    deletedAt: null,
    serviceVersion: 1,
  };
  const obligations = [
    ['fee', 'PLAN_FEE', '7000000'],
    ['deposit', 'DEPOSIT', '3000000'],
  ].map(([id, purpose, amount]) => ({
    id,
    purpose,
    amountDueVnd: new Prisma.Decimal(amount ?? '0'),
    orcaPaymentAllocationPaymentObligationId: [] as {
      amountVnd: Prisma.Decimal;
      orcaPaymentTransaction: { status: string };
    }[],
  }));
  const tx = {
    $queryRaw: jest.fn(async () => []),
    tenant: {
      findUnique: jest.fn(async () => ({ ...tenant })),
      findUniqueOrThrow: jest.fn(async () => ({ ...tenant })),
      update: jest.fn(async () => {
        tenant.serviceStatus = 'ACTIVE';
        tenant.serviceVersion++;
        return tenant;
      }),
    },
    sellerContract: {
      findFirst: jest.fn(
        async (): Promise<unknown> => ({
          id: contractId,
          planVersionId: contractId,
          depositRequiredVnd: new Prisma.Decimal('3000000'),
        }),
      ),
    },
    invoice: {
      findFirst: jest.fn(async (): Promise<unknown> => ({ id: contractId })),
    },
    user: {
      findMany: jest.fn(async () => [
        {
          id: owner.userId,
          roles: [{ role: { code: 'SELLER_OWNER', deletedAt: null } }],
        },
      ]),
    },
    servicePlanVersion: {
      findUnique: jest.fn(async () => ({
        monthlyFeeVnd: new Prisma.Decimal('7000000'),
      })),
    },
    paymentObligation: {
      findMany: jest.fn(async () => obligations),
      update: jest.fn(async () => ({})),
    },
    paymentTransaction: { create: jest.fn(async () => ({})) },
    paymentAllocation: {
      create: jest.fn(
        async ({
          data,
        }: {
          data: Prisma.PaymentAllocationUncheckedCreateInput;
        }) => {
          const obligation = obligations.find(
            (item) => item.id === data.paymentObligationId,
          );
          if (obligation)
            obligation.orcaPaymentAllocationPaymentObligationId.push({
              amountVnd: new Prisma.Decimal(String(data.amountVnd)),
              orcaPaymentTransaction: { status: 'VERIFIED' },
            });
          return {};
        },
      ),
    },
    sellerLedgerEntry: { create: jest.fn(async () => ({})) },
    outboxEvent: { createMany: jest.fn(async () => ({ count: 1 })) },
  };
  const db = {
    withOrcaActor: jest.fn(
      async (
        _context: unknown,
        run: (tx: PrismaTypes.TransactionClient) => Promise<unknown>,
      ) => run(tx as unknown as PrismaTypes.TransactionClient),
    ),
  };
  const config = new ConfigService({
    NODE_ENV: environment,
    COMMERCIAL_MOCK_PAYMENTS_ENABLED: enabled,
  });
  return {
    service: new MockOnboardingPaymentService(
      db as unknown as PrismaService,
      config,
    ),
    config,
    db,
    tx,
    tenant,
    obligations,
  };
}

describe('MockOnboardingPaymentService', () => {
  it.each(['production', 'staging', 'unknown'])(
    'allows mock payment in %s when enabled',
    async (environment) => {
      const f = fixture(environment);
      expect(mockPaymentsEnabled(f.config)).toBe(true);
      await expect(f.service.pay(owner, contractId)).resolves.toMatchObject({
        contractId,
        serviceStatus: 'ACTIVE',
      });
      expect(f.db.withOrcaActor).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['production', 'test'])(
    'respects an explicit mock payment opt-out in %s',
    async (environment) => {
      const f = fixture(environment, false);
      await expect(f.service.pay(owner, contractId)).rejects.toMatchObject({
        code: 'COMMERCIAL.MOCK_PAYMENT_DISABLED',
      });
      expect(f.db.withOrcaActor).not.toHaveBeenCalled();
    },
  );
  it('funds fee and deposit separately, records demo evidence, activates and replays without duplicate effects', async () => {
    const f = fixture();
    await expect(f.service.pay(owner, contractId)).resolves.toMatchObject({
      contractId,
      serviceStatus: 'ACTIVE',
      serviceVersion: 2,
    });
    expect(f.tx.paymentTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId,
        provider: 'MOCK',
        environment: 'SANDBOX',
        amountVnd: new Prisma.Decimal('10000000'),
        evidenceKey: `mock:${contractId}`,
      }),
    });
    expect(f.tx.sellerLedgerEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        accountKind: 'OPERATING',
        componentKey: 'PLAN_FEE',
        signedAmountVnd: new Prisma.Decimal('7000000'),
      }),
    });
    expect(f.tx.sellerLedgerEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        accountKind: 'DEPOSIT',
        componentKey: 'DEPOSIT',
        signedAmountVnd: new Prisma.Decimal('3000000'),
      }),
    });
    expect(f.tx.paymentObligation.update).toHaveBeenCalledTimes(2);
    await expect(f.service.pay(owner, contractId)).resolves.toMatchObject({
      serviceStatus: 'ACTIVE',
      serviceVersion: 2,
    });
    expect(f.tx.paymentTransaction.create).toHaveBeenCalledTimes(1);
    expect(f.tx.paymentAllocation.create).toHaveBeenCalledTimes(2);
    expect(f.tx.tenant.update).toHaveBeenCalledTimes(1);
    expect(f.db.withOrcaActor).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'TENANT',
        sellerUserId: owner.userId,
        tenantId,
        action: 'demo_payment.create',
      }),
      expect.any(Function),
    );
  });
  it('pays only the outstanding amount after a partial verified payment', async () => {
    const f = fixture();
    f.obligations[0]?.orcaPaymentAllocationPaymentObligationId.push({
      amountVnd: new Prisma.Decimal('2000000'),
      orcaPaymentTransaction: { status: 'VERIFIED' },
    });
    await f.service.pay(owner, contractId);
    expect(f.tx.paymentTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amountVnd: new Prisma.Decimal('8000000'),
      }),
    });
  });
  it.each(['SUSPENDED', 'CLOSED'])(
    'does not clear %s service state',
    async (status) => {
      const f = fixture();
      f.tenant.serviceStatus = status;
      await expect(f.service.pay(owner, contractId)).rejects.toMatchObject({
        code: 'COMMERCIAL.MOCK_PAYMENT_STATE_INVALID',
      });
      expect(f.tx.paymentTransaction.create).not.toHaveBeenCalled();
    },
  );
  it('rejects an unsigned or foreign contract and stale current contract without financial effects', async () => {
    const f = fixture();
    f.tx.sellerContract.findFirst.mockResolvedValue(null);
    await expect(f.service.pay(owner, contractId)).rejects.toMatchObject({
      code: 'COMMERCIAL.CONTRACT_NOT_ACCEPTED',
    });
    expect(f.tx.paymentTransaction.create).not.toHaveBeenCalled();
    f.tenant.currentContractId = tenantId;
    await expect(f.service.pay(owner, contractId)).rejects.toMatchObject({
      code: 'COMMERCIAL.CONTRACT_NOT_ACCEPTED',
    });
    expect(f.tx.paymentTransaction.create).not.toHaveBeenCalled();
  });
  it('returns a retryable business state while the worker has not issued the invoice', async () => {
    const f = fixture();
    f.tx.invoice.findFirst.mockResolvedValue(null);
    await expect(f.service.pay(owner, contractId)).rejects.toMatchObject({
      code: 'COMMERCIAL.MOCK_INVOICE_NOT_READY',
    });
    expect(f.tx.paymentTransaction.create).not.toHaveBeenCalled();
  });
  it('rejects Seller Staff before opening a transaction', async () => {
    const f = fixture();
    await expect(
      f.service.pay({ ...owner, roles: ['SELLER_STAFF'] }, contractId),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });
});
