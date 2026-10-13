import { Prisma, type Prisma as PrismaTypes } from '@prisma/client';

import {
  activateFundedSeller,
  currentContractFunded,
} from './commercial-activation';

const tenantId = '00000000-0000-4000-8000-000000000001';
const contractId = '00000000-0000-4000-8000-000000000002';
const now = new Date('2026-10-12T12:00:00Z');
const decimal = (value: string) => new Prisma.Decimal(value);
function fixture() {
  let serviceStatus = 'PENDING_ACTIVATION';
  let owners = [
    {
      id: 'owner',
      roles: [
        { role: { code: 'SELLER_OWNER', deletedAt: null as Date | null } },
      ],
    },
  ];
  let obligations = [
    {
      purpose: 'PLAN_FEE',
      orcaPaymentAllocationPaymentObligationId: [
        {
          amountVnd: decimal('4000000'),
          orcaPaymentTransaction: { status: 'VERIFIED' },
        },
      ],
    },
    {
      purpose: 'DEPOSIT',
      orcaPaymentAllocationPaymentObligationId: [
        {
          amountVnd: decimal('3000000'),
          orcaPaymentTransaction: { status: 'VERIFIED' },
        },
      ],
    },
  ];
  const update = jest.fn(async () => ({}));
  const outbox = jest.fn(async () => ({ count: 1 }));
  const tx = {
    tenant: {
      findUnique: jest.fn(async () => ({
        status: 'ACTIVE',
        serviceStatus,
        deletedAt: null,
        currentContractId: contractId,
      })),
      update,
    },
    sellerContract: {
      findFirst: jest.fn(async () => ({
        id: contractId,
        planVersionId: 'plan',
        depositRequiredVnd: decimal('3000000'),
      })),
    },
    user: { findMany: jest.fn(async () => owners) },
    servicePlanVersion: {
      findUnique: jest.fn(async () => ({ monthlyFeeVnd: decimal('4000000') })),
    },
    paymentObligation: { findMany: jest.fn(async () => obligations) },
    outboxEvent: { createMany: outbox },
  };
  return {
    tx: tx as unknown as PrismaTypes.TransactionClient,
    update,
    outbox,
    setService: (value: string) => {
      serviceStatus = value;
    },
    setOwners: (value: typeof owners) => {
      owners = value;
    },
    setObligations: (value: typeof obligations) => {
      obligations = value;
    },
  };
}

describe('commercial activation', () => {
  it('activates only with separately verified fee and deposit, and emits the durable welcome trigger', async () => {
    const f = fixture();
    await expect(activateFundedSeller(f.tx, tenantId, now)).resolves.toBe(true);
    expect(f.update).toHaveBeenCalledWith({
      where: { id: tenantId },
      data: {
        serviceStatus: 'ACTIVE',
        serviceActivatedAt: now,
        serviceVersion: { increment: 1 },
      },
    });
    expect(f.outbox).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          tenantId,
          type: 'commercial.service_activated',
          aggregateId: contractId,
        }),
      ],
    });
  });
  it('does not let excess fee allocations replace the deposit component', async () => {
    const f = fixture();
    f.setObligations([
      {
        purpose: 'PLAN_FEE',
        orcaPaymentAllocationPaymentObligationId: [
          {
            amountVnd: decimal('7000000'),
            orcaPaymentTransaction: { status: 'VERIFIED' },
          },
        ],
      },
    ]);
    await expect(activateFundedSeller(f.tx, tenantId, now)).resolves.toBe(
      false,
    );
    expect(f.update).not.toHaveBeenCalled();
    expect(f.outbox).not.toHaveBeenCalled();
  });
  it('ignores unverified payment claims', async () => {
    const f = fixture();
    f.setObligations([
      {
        purpose: 'PLAN_FEE',
        orcaPaymentAllocationPaymentObligationId: [
          {
            amountVnd: decimal('4000000'),
            orcaPaymentTransaction: { status: 'CREATED' },
          },
        ],
      },
      {
        purpose: 'DEPOSIT',
        orcaPaymentAllocationPaymentObligationId: [
          {
            amountVnd: decimal('3000000'),
            orcaPaymentTransaction: { status: 'VERIFIED' },
          },
        ],
      },
    ]);
    await expect(currentContractFunded(f.tx, tenantId, now)).resolves.toBe(
      false,
    );
    expect(f.update).not.toHaveBeenCalled();
  });
  it.each(['SUSPENDED', 'CLOSED', 'ACTIVE'])(
    'bank posting cannot clear service state %s',
    async (status) => {
      const f = fixture();
      f.setService(status);
      await expect(activateFundedSeller(f.tx, tenantId, now)).resolves.toBe(
        false,
      );
      expect(f.update).not.toHaveBeenCalled();
    },
  );
  it('requires a current verified Owner with a valid tenant role set', async () => {
    const f = fixture();
    f.setOwners([
      {
        id: 'owner',
        roles: [
          { role: { code: 'SELLER_OWNER', deletedAt: null } },
          { role: { code: 'ORCA_ADMIN', deletedAt: null } },
        ],
      },
    ]);
    await expect(currentContractFunded(f.tx, tenantId, now)).resolves.toBe(
      false,
    );
    expect(f.update).not.toHaveBeenCalled();
    f.setOwners([]);
    await expect(currentContractFunded(f.tx, tenantId, now)).resolves.toBe(
      false,
    );
  });
});
