import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';
import { BillingClock } from './billing-clock';
import { CloseoutSettlementService } from './closeout-settlement.service';

const tenantId = '10120001-0000-4000-8000-000000000001',
  contractId = '10120001-0000-4000-8000-000000000002',
  operationKey = '10120001-0000-4000-8000-000000000003';
const now = new Date('2026-11-05T02:00:00Z');
const actor: AuthPrincipal = {
  actorScope: 'PLATFORM',
  tenantId: null,
  userId: operationKey,
  sessionId: operationKey,
  roles: ['ORCA_ACCOUNTANT'],
  permissions: [],
  email: 'synthetic@example.test',
  fullName: 'Synthetic',
  phone: null,
  avatarUrl: null,
};
const command = {
  operationKey,
  contractId,
  expectedVersion: 2,
  amountVnd: '100',
  reason: 'Approved final debt offset',
  evidenceKey: `tenants/${tenantId}/contracts/${contractId}/closeout-${operationKey}.pdf`,
};
async function fixture() {
  const state = {
    has_stock: false,
    has_work: false,
    has_disputes: false,
    has_pending_finance: false,
    has_unpaid_obligations: false,
    has_open_statements: false,
    operating_vnd: new Prisma.Decimal(-100),
    deposit_vnd: new Prisma.Decimal(300),
  };
  const contract = {
    id: contractId,
    version: 2,
    status: 'TERMINATING',
    closureRequestedAt: new Date('2026-11-01'),
  };
  const entries = jest.fn(async () => ({})),
    receipts = jest.fn(
      async (input: { data: Prisma.PayoutOperationCreateInput }) => input,
    ),
    transfers = jest.fn(async () => ({}));
  const prior = jest.fn<Promise<unknown>, []>().mockResolvedValue(null);
  const tx = {
    $queryRaw: jest.fn(async (query: TemplateStringsArray) =>
      query.join('').includes('orca_closeout_snapshot') ? [state] : [],
    ),
    $executeRaw: jest.fn(async () => 1),
    tenant: {
      findUnique: jest.fn(async () => ({
        currentContractId: contractId,
        serviceStatus: 'SUSPENDED',
      })),
    },
    sellerContract: { findFirst: jest.fn(async () => contract) },
    sellerLedgerEntry: { create: entries },
    payoutOperation: { findUnique: prior, create: receipts },
    payoutTransfer: {
      findUnique: jest.fn(async () => null),
      create: transfers,
    },
    paymentObligation: {
      findMany: jest.fn<Promise<unknown[]>, []>().mockResolvedValue([]),
      update: jest.fn(async () => ({})),
    },
    ledgerObligationOffset: { create: jest.fn(async () => ({})) },
    outboxEvent: { createMany: jest.fn(async () => ({ count: 1 })) },
  };
  const db = {
    withOrcaActor: jest.fn(
      async (_ctx: unknown, work: (client: unknown) => Promise<unknown>) =>
        work(tx),
    ),
  };
  const artifacts = {
    evidenceHash: jest.fn(async () => 'synthetic'),
    putImmutable: jest.fn(async () => 'synthetic'),
  };
  const module = await Test.createTestingModule({
    providers: [
      CloseoutSettlementService,
      { provide: PrismaService, useValue: db },
      { provide: BillingClock, useValue: { now: () => now } },
      { provide: PrivateArtifactStorage, useValue: artifacts },
    ],
  }).compile();
  return {
    service: module.get(CloseoutSettlementService),
    state,
    contract,
    entries,
    receipts,
    transfers,
    prior,
    tx,
    db,
    artifacts,
  };
}
describe('CloseoutSettlementService', () => {
  it('exposes the remaining debt and blockers without implying an available withdrawal', async () => {
    const f = await fixture();
    f.state.has_stock = true;
    expect(await f.service.summary(actor, tenantId)).toMatchObject({
      contractId,
      contractVersion: 2,
      isTerminating: true,
      debtVnd: '100',
      refundableVnd: '0',
      blockers: ['STOCK', 'DEBT'],
    });
  });
  it('shows exact refundable balances only after all obligations clear', async () => {
    const f = await fixture();
    f.state.operating_vnd = new Prisma.Decimal(20);
    expect(await f.service.summary(actor, tenantId)).toMatchObject({
      refundableVnd: '320',
      blockers: [],
    });
  });
  it('uploads immutable private evidence only for the requested contract', async () => {
    const f = await fixture();
    const pdf = Buffer.from('%PDF-1.7 synthetic only');
    const result = await f.service.uploadEvidence(actor, tenantId, pdf);
    expect(result.evidenceKey).toMatch(
      new RegExp(
        '^tenants/' + tenantId + '/contracts/' + contractId + '/closeout-',
      ),
    );
    expect(f.artifacts.putImmutable).toHaveBeenCalledWith(
      result.evidenceKey,
      pdf,
      'application/pdf',
    );
  });
  it('rejects invalid evidence and an active agreement before upload', async () => {
    const f = await fixture();
    await expect(
      f.service.uploadEvidence(actor, tenantId, Buffer.from('not a PDF')),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.PDF_REQUIRED' });
    f.contract.status = 'CONFIRMED';
    await expect(
      f.service.uploadEvidence(actor, tenantId, Buffer.from('%PDF-1.7')),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CLOSURE_STALE' });
    expect(f.artifacts.putImmutable).not.toHaveBeenCalled();
  });
  it('allocates approved deposit offsets only to the unpaid part of an obligation', async () => {
    const f = await fixture();
    f.tx.paymentObligation.findMany.mockResolvedValue([
      {
        id: operationKey,
        amountDueVnd: new Prisma.Decimal(150),
        ledgerOffsets: [{ amountVnd: new Prisma.Decimal(20) }],
        orcaPaymentAllocationPaymentObligationId: [
          {
            amountVnd: new Prisma.Decimal(30),
            orcaPaymentTransaction: { status: 'VERIFIED' },
          },
          {
            amountVnd: new Prisma.Decimal(500),
            orcaPaymentTransaction: { status: 'PENDING' },
          },
        ],
      },
    ]);
    await f.service.offset(actor, tenantId, command);
    expect(f.tx.ledgerObligationOffset.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId,
        paymentObligationId: operationKey,
        amountVnd: new Prisma.Decimal(100),
      }),
    });
    expect(f.tx.paymentObligation.update).toHaveBeenCalledWith({
      where: { id: operationKey },
      data: { status: 'SATISFIED' },
    });
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
  ] as const)('denies money settlement by %s before writes', async (role) => {
    const f = await fixture();
    const other = {
      ...actor,
      roles: [role],
      actorScope: role.startsWith('SELLER_')
        ? ('TENANT' as const)
        : ('PLATFORM' as const),
      tenantId: role.startsWith('SELLER_') ? tenantId : null,
    };
    await expect(
      f.service.offset(other, tenantId, command),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });
  it('records two equal opposite deposit/debt legs without a fabricated payment', async () => {
    const f = await fixture();
    const result = await f.service.offset(actor, tenantId, command);
    expect(result).toMatchObject({
      status: 'OFFSET_RECORDED',
      operatingBalanceVnd: '0',
      depositBalanceVnd: '200',
    });
    expect(f.entries).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entryType: 'DEPOSIT_OFFSET',
        accountKind: 'DEPOSIT',
        signedAmountVnd: new Prisma.Decimal(-100),
      }),
    });
    expect(f.entries).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entryType: 'DEPOSIT_OFFSET',
        accountKind: 'OPERATING',
        signedAmountVnd: new Prisma.Decimal(100),
      }),
    });
    expect(f.transfers).not.toHaveBeenCalled();
    expect(f.receipts).toHaveBeenCalledTimes(1);
  });
  it.each(['debt', 'deposit'])(
    'rejects offsets above %s without money effects',
    async (limit) => {
      const f = await fixture();
      if (limit === 'debt') f.state.operating_vnd = new Prisma.Decimal(-99);
      else f.state.deposit_vnd = new Prisma.Decimal(99);
      await expect(
        f.service.offset(actor, tenantId, command),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.CLOSEOUT_OFFSET_EXCEEDED' });
      expect(f.entries).not.toHaveBeenCalled();
      expect(f.receipts).not.toHaveBeenCalled();
    },
  );
  it('rejects a stale contract before financial writes', async () => {
    const f = await fixture();
    f.contract.version = 3;
    await expect(
      f.service.offset(actor, tenantId, command),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CLOSURE_STALE' });
    expect(f.entries).not.toHaveBeenCalled();
  });
  it('rejects a nonterminating contract instead of allowing deposit withdrawal', async () => {
    const f = await fixture();
    f.contract.status = 'CONFIRMED';
    await expect(
      f.service.offset(actor, tenantId, command),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CLOSURE_STALE' });
    expect(f.entries).not.toHaveBeenCalled();
  });
  it('rejects proof from another contract before calling storage', async () => {
    const f = await fixture();
    await expect(
      f.service.offset(actor, tenantId, {
        ...command,
        evidenceKey: 'other-seller.pdf',
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CLOSEOUT_EVIDENCE_INVALID' });
    expect(f.artifacts.evidenceHash).not.toHaveBeenCalled();
  });
  it.each([
    'has_stock',
    'has_work',
    'has_disputes',
    'has_pending_finance',
    'has_unpaid_obligations',
    'has_open_statements',
  ] as const)('blocks refund while %s remains', async (field) => {
    const f = await fixture();
    f.state.operating_vnd = new Prisma.Decimal(0);
    f.state[field] = true;
    await expect(
      f.service.refund(actor, tenantId, {
        ...command,
        amountVnd: '300',
        bankReference: 'synthetic-bank',
        transferredAt: now.toISOString(),
      }),
    ).rejects.toMatchObject({ category: 'BUSINESS_RULE' });
    expect(f.transfers).not.toHaveBeenCalled();
    expect(f.entries).not.toHaveBeenCalled();
  });
  it('records exact final balances after actual transfer on a nonweekly day', async () => {
    const f = await fixture();
    f.state.operating_vnd = new Prisma.Decimal(20);
    const result = await f.service.refund(actor, tenantId, {
      ...command,
      amountVnd: '320',
      bankReference: 'synthetic-bank',
      transferredAt: now.toISOString(),
    });
    expect(result).toMatchObject({
      status: 'REFUNDED',
      operatingBalanceVnd: '0',
      depositBalanceVnd: '0',
    });
    expect(result.entryIds).toHaveLength(2);
    expect(f.transfers).toHaveBeenCalledWith({
      data: expect.objectContaining({
        transferKind: 'CLOSEOUT',
        status: 'CONFIRMED',
        amountVnd: new Prisma.Decimal(320),
        confirmedAt: now,
      }),
    });
  });
  it('rejects a different final amount without recording transfer', async () => {
    const f = await fixture();
    f.state.operating_vnd = new Prisma.Decimal(0);
    await expect(
      f.service.refund(actor, tenantId, {
        ...command,
        amountVnd: '299',
        bankReference: 'synthetic-bank',
        transferredAt: now.toISOString(),
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CLOSEOUT_REFUND_INVALID' });
    expect(f.transfers).not.toHaveBeenCalled();
  });
  it('rejects malformed time before reading database', async () => {
    const f = await fixture();
    await expect(
      f.service.refund(actor, tenantId, {
        ...command,
        bankReference: 'synthetic-bank',
        transferredAt: '2026-11-05',
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CLOSEOUT_REFUND_INVALID' });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });
  it('replays an immutable operation without creating new ledger entries or requiring storage again', async () => {
    const f = await fixture();
    await f.service.offset(actor, tenantId, command);
    const data = f.receipts.mock.calls[0]?.[0];
    // Capture the real receipt written by the first invocation at the DB boundary.
    const saved: unknown = data;
    if (!saved || typeof saved !== 'object' || !('data' in saved))
      throw new Error('Expected stored operation');
    f.prior.mockResolvedValue(saved.data);
    f.entries.mockClear();
    f.receipts.mockClear();
    f.artifacts.evidenceHash.mockClear();
    await expect(
      f.service.offset(actor, tenantId, command),
    ).resolves.toMatchObject({ status: 'OFFSET_RECORDED' });
    expect(f.entries).not.toHaveBeenCalled();
    expect(f.receipts).not.toHaveBeenCalled();
    expect(f.artifacts.evidenceHash).not.toHaveBeenCalled();
  });
});
