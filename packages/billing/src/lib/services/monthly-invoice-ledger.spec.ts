import { Prisma, type LedgerEntryType } from '@prisma/client';
import { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';
import { MonthlyInvoiceService } from './monthly-invoice.service';
const tenantId = '10120001-0000-4000-8000-000000000001',
  contractId = '10120001-0000-4000-8000-000000000002';
const now = new Date('2026-11-02T02:00:00Z');
const actor: AuthPrincipal = {
  actorScope: 'PLATFORM',
  tenantId: null,
  userId: contractId,
  sessionId: contractId,
  roles: ['ORCA_ACCOUNTANT'],
  permissions: [],
  email: 'synthetic@example.test',
  fullName: 'Synthetic',
  phone: null,
  avatarUrl: null,
};
function fixture() {
  const ledgerCredits: Array<{
    id: string;
    entryType: LedgerEntryType;
    sourceType: string;
    effectiveAt: Date;
    signedAmountVnd: Prisma.Decimal;
  }> = [];
  const state = {
    allowed: true,
    claimSourceAvailable: true,
    pending: false,
    waiting: 0,
    planFee: new Prisma.Decimal(100),
    activated: new Date('2026-10-01'),
    status: 'ACTIVE',
  };
  const existing = jest.fn<Promise<unknown>, []>().mockResolvedValue(null),
    closure = jest.fn<Promise<unknown>, []>().mockResolvedValue(null);
  const invoice = jest.fn(async () => ({})),
    lines = jest.fn(async () => ({ count: 1 })),
    debit = jest.fn(async () => ({})),
    obligation = jest.fn(async () => ({}));
  const contract = {
    id: contractId,
    planVersionId: contractId,
    effectiveFrom: new Date('2026-01-01'),
    effectiveTo: null as Date | null,
  };
  const events = [
    {
      id: contractId,
      eventAt: new Date('2026-10-15'),
      calculationSnapshot: { contractId },
      feeType: 'PICK_PACK_ORDER',
      quantity: new Prisma.Decimal(1),
      unit: 'ORDER',
      unitPriceVnd: new Prisma.Decimal(100),
      amountVnd: new Prisma.Decimal(100),
    },
  ];
  const tx = {
    $queryRaw: jest.fn(async (query: TemplateStringsArray) =>
      query.join('').includes('orca_claim_statement_contracts')
        ? state.claimSourceAvailable
          ? ledgerCredits
              .filter((e) => e.entryType === 'CLAIM_CREDIT')
              .map((e) => ({ ledger_id: e.id, contract_id: contractId }))
          : []
        : query.join('').includes('cycle_scope')
          ? [{ allowed: state.allowed }]
          : [{ pending: state.pending }],
    ),
    $executeRaw: jest.fn(async () => 1),
    tenant: {
      findFirst: jest.fn(async () => ({
        currentContractId: contractId,
        serviceActivatedAt: state.activated,
        serviceStatus: state.status,
      })),
    },
    sellerContract: {
      findFirst: jest.fn(async () => contract),
      findMany: jest.fn(async () => [contract]),
    },
    invoice: {
      findUnique: existing,
      findMany: jest.fn(async () => []),
      create: invoice,
      update: jest.fn(async () => ({})),
    },
    invoiceLine: { createMany: lines },
    sellerPlanChange: {
      count: jest.fn(async () => state.waiting),
      findFirst: jest.fn(async () => null),
    },
    servicePlanVersion: {
      findUnique: jest.fn(async () => ({
        id: contractId,
        versionNo: 1,
        monthlyFeeVnd: state.planFee,
      })),
    },
    sellerLedgerEntry: {
      create: debit,
      findMany: jest.fn(async (query: Prisma.SellerLedgerEntryFindManyArgs) => {
        const filter = query.where?.entryType;
        const allowed =
          typeof filter === 'string'
            ? [filter]
            : Array.isArray(filter?.in)
              ? filter.in
              : [];
        return ledgerCredits.filter((entry) =>
          allowed.includes(entry.entryType),
        );
      }),
    },
    paymentObligation: { create: obligation },
    billableEvent: { findMany: jest.fn(async () => events) },
    billingPeriodClosure: {
      findUnique: closure,
      create: jest.fn(async () => ({})),
    },
    outboxEvent: { createMany: jest.fn(async () => ({ count: 1 })) },
  };
  const db = {
    withSystemJobContext: jest.fn(
      async (
        _job: unknown,
        _action: unknown,
        work: (tx: unknown) => Promise<unknown>,
      ) => work(tx),
    ),
    withOrcaActor: jest.fn(
      async (_ctx: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work(tx),
    ),
  };
  return {
    service: new MonthlyInvoiceService(db as unknown as PrismaService, {
      now: () => now,
    }),
    state,
    existing,
    closure,
    invoice,
    lines,
    debit,
    obligation,
    events,
    ledgerCredits,
    tx,
    db,
  };
}
describe('MonthlyInvoiceService ledger compatibility for weekly payouts', () => {
  it('deducts an approved claim credit on the next fee statement without posting money again', async () => {
    const f = fixture();
    f.ledgerCredits.push({
      id: tenantId,
      entryType: 'CLAIM_CREDIT',
      sourceType: 'APPROVED_CLAIM',
      effectiveAt: new Date('2026-10-20'),
      signedAmountVnd: new Prisma.Decimal(50),
    });
    await f.service.close(tenantId, '2026-10', actor);
    expect(f.lines).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          ledgerEntryId: tenantId,
          descriptionSnapshot: 'CLAIM_CREDIT',
          amountVnd: new Prisma.Decimal(-50),
        }),
      ]),
    });
    expect(f.invoice).toHaveBeenCalledWith({
      data: expect.objectContaining({ totalVnd: new Prisma.Decimal(50) }),
    });
    expect(f.debit).not.toHaveBeenCalled();
    expect(f.obligation).not.toHaveBeenCalled();
  });
  it('uses the frozen claim contract after its effective end rather than the credit date', async () => {
    const f = fixture();
    f.tx.sellerContract.findMany.mockResolvedValue([
      {
        id: contractId,
        planVersionId: contractId,
        effectiveFrom: new Date('2026-01-01'),
        effectiveTo: new Date('2026-09-30'),
      },
    ]);
    f.ledgerCredits.push({
      id: tenantId,
      entryType: 'CLAIM_CREDIT',
      sourceType: 'APPROVED_CLAIM',
      effectiveAt: new Date('2026-10-20'),
      signedAmountVnd: new Prisma.Decimal(50),
    });
    await expect(
      f.service.close(tenantId, '2026-10', actor),
    ).resolves.toMatchObject({ invoiceIds: expect.any(Array) });
    expect(f.debit).not.toHaveBeenCalled();
  });
  it('fails closed without an authoritative claim contract instead of guessing a current contract', async () => {
    const f = fixture();
    f.state.claimSourceAvailable = false;
    f.ledgerCredits.push({
      id: tenantId,
      entryType: 'CLAIM_CREDIT',
      sourceType: 'APPROVED_CLAIM',
      effectiveAt: new Date('2026-10-20'),
      signedAmountVnd: new Prisma.Decimal(50),
    });
    await expect(
      f.service.close(tenantId, '2026-10', actor),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.BILLING_SOURCE_CONTRACT' });
    expect(f.invoice).not.toHaveBeenCalled();
    expect(f.debit).not.toHaveBeenCalled();
  });
  it('issues one subscription debit and one payable obligation with a seven-day due date', async () => {
    const f = fixture();
    const id = await f.service.subscribe(tenantId);
    expect(typeof id).toBe('string');
    expect(f.debit).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId,
        entryType: 'FEE',
        signedAmountVnd: new Prisma.Decimal(-100),
        sourceType: 'SUBSCRIPTION',
        sourceId: id,
      }),
    });
    expect(f.obligation).toHaveBeenCalledWith({
      data: expect.objectContaining({
        invoiceId: id,
        purpose: 'PLAN_FEE',
        amountDueVnd: new Prisma.Decimal(100),
        dueOn: new Date('2026-11-09'),
      }),
    });
    expect(f.tx.invoice.update).toHaveBeenCalledWith({
      where: { id },
      data: { status: 'ISSUED', issuedAt: now },
    });
  });
  it('replays an existing subscription without another invoice, debit or obligation', async () => {
    const f = fixture();
    f.existing.mockResolvedValue({ id: contractId });
    expect(await f.service.subscribe(tenantId)).toBe(contractId);
    expect(f.debit).not.toHaveBeenCalled();
    expect(f.obligation).not.toHaveBeenCalled();
    expect(f.invoice).not.toHaveBeenCalled();
  });
  it('keeps a scheduled plan change retryable and creates no financial effects', async () => {
    const f = fixture();
    f.state.waiting = 1;
    await expect(f.service.subscribe(tenantId)).rejects.toMatchObject({
      code: 'COMMERCIAL.BILLING_PLAN_CHANGE_PENDING',
      retryable: true,
    });
    expect(f.invoice).not.toHaveBeenCalled();
    expect(f.debit).not.toHaveBeenCalled();
  });
  it.each(['CLOSED', 'NEW_ACTIVATION'])(
    'does not bill a seller in %s',
    async (status) => {
      const f = fixture();
      if (status === 'CLOSED') f.state.status = status;
      else f.state.activated = now;
      expect(await f.service.subscribe(tenantId)).toBeNull();
      expect(f.invoice).not.toHaveBeenCalled();
    },
  );
  it('does not invent debt for a zero-cost plan', async () => {
    const f = fixture();
    f.state.planFee = new Prisma.Decimal(0);
    await f.service.subscribe(tenantId);
    expect(f.debit).not.toHaveBeenCalled();
    expect(f.obligation).not.toHaveBeenCalled();
  });
  it('requires the scoped subscription worker before writes', async () => {
    const f = fixture();
    f.state.allowed = false;
    await expect(f.service.subscribe(tenantId)).rejects.toMatchObject({
      code: 'COMMERCIAL.BILLING_WORKER_REQUIRED',
    });
    expect(f.invoice).not.toHaveBeenCalled();
  });
  it.each(['PICK_PACK_ORDER', 'FREIGHT'])(
    'closes %s without debiting or requesting payment twice',
    async (feeType) => {
      const f = fixture();
      f.events[0]!.feeType = feeType;
      const result = await f.service.close(tenantId, '2026-10', actor);
      expect(result.invoiceIds).toHaveLength(1);
      expect(f.lines).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            billableEventId: contractId,
            amountVnd: new Prisma.Decimal(100),
            obligationPurpose: null,
          }),
        ],
      });
      expect(f.debit).not.toHaveBeenCalled();
      expect(f.obligation).not.toHaveBeenCalled();
      expect(f.tx.billingPeriodClosure.create).toHaveBeenCalledTimes(1);
    },
  );
  it('replays a closed financial period without new source allocation or invoice', async () => {
    const f = fixture();
    f.closure.mockResolvedValue({ invoiceIds: [contractId] });
    expect(await f.service.close(tenantId, '2026-10', actor)).toEqual({
      invoiceIds: [contractId],
    });
    expect(f.invoice).not.toHaveBeenCalled();
    expect(f.tx.billableEvent.findMany).not.toHaveBeenCalled();
  });
  it('previews uninvoiced fees in the seller-scoped Accountant context used by close', async () => {
    const f = fixture();

    const preview = await f.service.preview(tenantId, '2026-10', actor);

    expect(preview).toMatchObject({
      month: '2026-10',
      alreadyClosed: false,
      billableEventCount: 1,
      billableTotalVnd: '100',
    });
    expect(f.db.withOrcaActor).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'PLATFORM',
        action: 'finance.read',
        tenantId,
      }),
      expect.any(Function),
    );
    expect(f.db.withSystemJobContext).not.toHaveBeenCalled();
  });
  it('blocks period close while an upstream financial effect is pending', async () => {
    const f = fixture();
    f.state.pending = true;
    await expect(
      f.service.close(tenantId, '2026-10', actor),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.BILLING_SOURCES_PENDING' });
    expect(f.invoice).not.toHaveBeenCalled();
    expect(f.tx.billingPeriodClosure.create).not.toHaveBeenCalled();
  });
  it('denies non-Accountant closure and rejects an open month', async () => {
    const f = fixture();
    await expect(
      f.service.close(tenantId, '2026-10', { ...actor, roles: ['ORCA_ADMIN'] }),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    await expect(
      f.service.close(tenantId, '2026-11', actor),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.BILLING_PERIOD_OPEN' });
    expect(f.invoice).not.toHaveBeenCalled();
  });
  it('rejects a source whose frozen contract cannot be resolved', async () => {
    const f = fixture();
    const source = f.events[0];
    if (!source) throw new Error('Expected source');
    source.calculationSnapshot.contractId = tenantId;
    await expect(
      f.service.close(tenantId, '2026-10', actor),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.BILLING_SOURCE_CONTRACT' });
    expect(f.invoice).not.toHaveBeenCalled();
  });
});
