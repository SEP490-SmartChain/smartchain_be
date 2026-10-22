import { Prisma, type Prisma as PrismaTypes } from '@prisma/client';

import { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';

import { CommercialLifecycleService } from './commercial-lifecycle.service';

const tenantId = '00000000-0000-4000-8000-000000000001';
const contractId = '00000000-0000-4000-8000-000000000002';
const actor: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000003',
  tenantId: null,
  sessionId: '00000000-0000-4000-8000-000000000004',
  actorScope: 'PLATFORM',
  email: 'admin@example.test',
  fullName: 'Admin',
  phone: null,
  avatarUrl: null,
  roles: ['ORCA_ADMIN'],
  permissions: [],
};
function fixture() {
  const counts = {
    stock: 0,
    reservations: 0,
    orders: 0,
    inbound: 0,
    returns: 0,
    claims: 0,
    disputes: 0,
    carrier: 0,
    drafts: 0,
    unbilled: 0,
    pending: 0,
    transfers: 0,
    statements: 0,
  };
  const balance = { value: '0' };
  const contract = { id: contractId, status: 'TERMINATING', version: 2 };
  const tenant = {
    currentContractId: contractId,
    serviceStatus: 'SUSPENDED',
    serviceVersion: 2,
  };
  const updateContract = jest.fn(async () => ({})),
    updateTenant = jest.fn(async () => ({})),
    outbox = jest.fn(async () => ({ count: 1 }));
  const count = (key: keyof typeof counts) => ({
    count: jest.fn(async () => counts[key]),
  });
  const tx = {
    $executeRaw: jest.fn(async () => 1),
    $queryRaw: jest.fn(async (query: TemplateStringsArray) =>
      query.join('').includes('orca_closeout_snapshot')
        ? [
            {
              has_stock: Boolean(counts.stock || counts.reservations),
              has_work: Boolean(
                counts.orders || counts.inbound || counts.returns,
              ),
              has_disputes: Boolean(
                counts.claims || counts.disputes || counts.carrier,
              ),
              has_pending_finance: Boolean(
                counts.drafts ||
                  counts.unbilled ||
                  counts.pending ||
                  counts.transfers,
              ),
              has_unpaid_obligations: false,
              has_open_statements: Boolean(counts.statements),
              operating_vnd: new Prisma.Decimal(0),
              deposit_vnd: new Prisma.Decimal(balance.value),
            },
          ]
        : [],
    ),
    tenant: {
      findUnique: jest.fn(async () => tenant),
      update: updateTenant,
    },
    sellerContract: {
      findUnique: jest.fn(async () => contract),
      update: updateContract,
    },
    inventoryStock: count('stock'),
    inventoryReservation: count('reservations'),
    order: count('orders'),
    inboundShipment: count('inbound'),
    returnOrder: count('returns'),
    claim: count('claims'),
    payoutDispute: count('disputes'),
    disputeTicket: count('carrier'),
    invoice: count('drafts'),
    billableEvent: count('unbilled'),
    paymentTransaction: count('pending'),
    payoutTransfer: count('transfers'),
    payoutStatement: count('statements'),
    paymentObligation: { findMany: jest.fn(async () => []) },
    sellerLedgerEntry: {
      groupBy: jest.fn(async () => [
        {
          accountKind: 'DEPOSIT',
          _sum: { signedAmountVnd: new Prisma.Decimal(balance.value) },
        },
      ]),
    },
    outboxEvent: { createMany: outbox },
  };
  const prisma = {
    withOrcaActor: jest.fn(
      async (
        _context: unknown,
        work: (tx: PrismaTypes.TransactionClient) => Promise<unknown>,
      ) => work(tx as unknown as PrismaTypes.TransactionClient),
    ),
  };
  return {
    service: new CommercialLifecycleService(
      prisma as unknown as PrismaService,
      { now: () => new Date('2026-10-15T03:00:00Z') },
    ),
    counts,
    balance,
    contract,
    tenant,
    updateContract,
    updateTenant,
    outbox,
    prisma,
  };
}

describe('commercial closeout', () => {
  it('replays a completed closure without another state update or audit event', async () => {
    const f = fixture();
    f.contract.status = 'TERMINATED';
    f.contract.version = 3;
    f.tenant.serviceStatus = 'CLOSED';
    await expect(
      f.service.finalizeClosure(actor, tenantId, {
        expectedVersion: 2,
        reason: 'All settlement evidence verified',
      }),
    ).resolves.toEqual({ contractId, status: 'TERMINATED' });
    expect(f.updateContract).not.toHaveBeenCalled();
    expect(f.updateTenant).not.toHaveBeenCalled();
    expect(f.outbox).not.toHaveBeenCalled();
    await expect(
      f.service.finalizeClosure(actor, tenantId, {
        expectedVersion: 1,
        reason: 'Stale operation',
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CLOSURE_STALE' });
  });
  it('closes only the current fully settled terminating agreement and appends an audit event', async () => {
    const f = fixture();
    await expect(
      f.service.finalizeClosure(actor, tenantId, {
        expectedVersion: 2,
        reason: 'All settlement evidence verified',
      }),
    ).resolves.toEqual({ contractId, status: 'TERMINATED' });
    expect(f.updateContract).toHaveBeenCalledWith({
      where: { id: contractId },
      data: { status: 'TERMINATED', version: { increment: 1 } },
    });
    expect(f.updateTenant).toHaveBeenCalledWith({
      where: { id: tenantId },
      data: { serviceStatus: 'CLOSED', serviceVersion: { increment: 1 } },
    });
    expect(f.outbox).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          type: 'commercial.contract_closed',
          tenantId,
          aggregateId: contractId,
        }),
      ],
    });
  });
  it.each([
    ['stock', 'CLOSURE_STOCK_REMAINS'],
    ['reservations', 'CLOSURE_STOCK_REMAINS'],
    ['orders', 'CLOSURE_WORK_REMAINS'],
    ['inbound', 'CLOSURE_WORK_REMAINS'],
    ['returns', 'CLOSURE_WORK_REMAINS'],
    ['claims', 'CLOSURE_DISPUTES_REMAIN'],
    ['disputes', 'CLOSURE_DISPUTES_REMAIN'],
    ['carrier', 'CLOSURE_DISPUTES_REMAIN'],
    ['drafts', 'CLOSURE_SETTLEMENT_REMAINS'],
    ['unbilled', 'CLOSURE_SETTLEMENT_REMAINS'],
    ['pending', 'CLOSURE_SETTLEMENT_REMAINS'],
    ['transfers', 'CLOSURE_SETTLEMENT_REMAINS'],
    ['statements', 'CLOSURE_SETTLEMENT_REMAINS'],
  ] as const)('blocks closure when %s remains', async (field, code) => {
    const f = fixture();
    f.counts[field] = 1;
    await expect(
      f.service.finalizeClosure(actor, tenantId, {
        expectedVersion: 2,
        reason: 'Close',
      }),
    ).rejects.toMatchObject({ code: `COMMERCIAL.${code}` });
    expect(f.updateContract).not.toHaveBeenCalled();
    expect(f.updateTenant).not.toHaveBeenCalled();
    expect(f.outbox).not.toHaveBeenCalled();
  });
  it.each(['3000000', '-4000000'])(
    'requires evidenced refund/settlement for balance %s',
    async (value) => {
      const f = fixture();
      f.balance.value = value;
      await expect(
        f.service.finalizeClosure(actor, tenantId, {
          expectedVersion: 2,
          reason: 'Close',
        }),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.CLOSURE_SETTLEMENT_REMAINS',
      });
      expect(f.updateContract).not.toHaveBeenCalled();
    },
  );
  it('rejects stale versions without changing state', async () => {
    const f = fixture();
    await expect(
      f.service.finalizeClosure(actor, tenantId, {
        expectedVersion: 1,
        reason: 'Close',
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CLOSURE_STALE' });
    expect(f.updateContract).not.toHaveBeenCalled();
  });
  it('keeps Accountant money verification separate from Admin closure authority', async () => {
    const f = fixture();
    await expect(
      f.service.finalizeClosure(
        { ...actor, roles: ['ORCA_ACCOUNTANT'] },
        tenantId,
        { expectedVersion: 2, reason: 'Close' },
      ),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.ADMIN_REQUIRED' });
    expect(f.prisma.withOrcaActor).not.toHaveBeenCalled();
  });
});
