import { Prisma } from '@prisma/client';
import { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';
import { LedgerQueryService } from './ledger-query.service';
const id = '10120001-0000-4000-8000-000000000001',
  now = new Date('2026-11-05T02:00:00Z');
const actor: AuthPrincipal = {
  actorScope: 'TENANT',
  tenantId: id,
  userId: id,
  sessionId: id,
  roles: ['SELLER_OWNER'],
  permissions: [],
  email: 'synthetic@example.test',
  fullName: 'Synthetic',
  phone: null,
  avatarUrl: null,
};
function fixture() {
  const row = {
    id,
    accountKind: 'OPERATING',
    entryType: 'FEE',
    signedAmountVnd: new Prisma.Decimal('-9007199254740993'),
    sourceType: 'SYNTHETIC',
    sourceId: id,
    componentKey: 'FEE',
    effectiveAt: now,
    postedAt: now,
    reversesEntryId: null,
    evidenceRef: 'private-marker',
  };
  const entries = jest.fn(async () => [row, row]),
    policy = { credit_limit: new Prisma.Decimal(100), due_days: 7 },
    balance = { amount: '-100', oldest: new Date('2026-10-27T02:00:00Z') };
  const tx = {
    $executeRaw: jest.fn(async () => 1),
    $queryRaw: jest.fn(async (query: TemplateStringsArray) =>
      query.join('').includes('credit_limit')
        ? [policy]
        : [{ posted_at: balance.oldest }],
    ),
    sellerLedgerEntry: {
      findMany: entries,
      groupBy: jest.fn(async () => [
        {
          accountKind: 'OPERATING',
          _sum: { signedAmountVnd: new Prisma.Decimal(balance.amount) },
        },
      ]),
    },
    billableEvent: {
      findMany: jest.fn(
        async () =>
          [] as {
            id: string;
            feeType: string;
            refType: string;
            refId: string;
          }[],
      ),
    },
    order: {
      findMany: jest.fn(
        async () => [] as { id: string; kind: 'SALES' | 'WITHDRAWAL' }[],
      ),
    },
  };
  const db = {
    withOrcaActor: jest.fn(
      async (_ctx: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work(tx),
    ),
  };
  return {
    service: new LedgerQueryService(db as unknown as PrismaService, {
      now: () => now,
    }),
    entries,
    db,
    policy,
    balance,
    tx,
    row,
  };
}
describe('LedgerQueryService', () => {
  it('labels posted handling from its fee source and authorized parent kind without exposing source evidence', async () => {
    const f = fixture();
    f.row.sourceType = 'BILLABLE_EVENT';
    f.tx.billableEvent.findMany.mockResolvedValue([
      { id, feeType: 'PICK_PACK_ORDER', refType: 'ORDER', refId: id },
    ]);
    f.tx.order.findMany.mockResolvedValue([{ id, kind: 'WITHDRAWAL' }]);
    const result = await f.service.entries(actor, { limit: 1 });
    expect(result.items[0]).toMatchObject({
      feeType: 'PICK_PACK_ORDER',
      orderKind: 'WITHDRAWAL',
    });
    expect(f.tx.billableEvent.findMany).toHaveBeenCalledWith({
      where: { tenantId: id, id: { in: [id] } },
      select: { id: true, feeType: true, refType: true, refId: true },
    });
    expect(f.db.withOrcaActor).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'orders.read', tenantId: id }),
      expect.any(Function),
    );
    expect(JSON.stringify(result)).not.toContain('private-marker');
  });
  it('does not load order metadata for finance-only Accountant authority', async () => {
    const f = fixture();
    f.row.sourceType = 'BILLABLE_EVENT';
    f.tx.billableEvent.findMany.mockResolvedValue([
      { id, feeType: 'PICK_PACK_ORDER', refType: 'ORDER', refId: id },
    ]);
    const result = await f.service.entries(
      {
        ...actor,
        actorScope: 'PLATFORM',
        tenantId: null,
        roles: ['ORCA_ACCOUNTANT'],
      },
      { limit: 1, tenantId: id },
    );
    expect(result.items[0]).toMatchObject({
      feeType: 'PICK_PACK_ORDER',
      orderKind: null,
    });
    expect(f.tx.order.findMany).not.toHaveBeenCalled();
  });
  it('returns exact money and a cursor while excluding private evidence', async () => {
    const f = fixture();
    const result = await f.service.entries(actor, {
      limit: 1,
      accountKind: 'OPERATING',
      cursor: id,
    });
    expect(result.items[0]?.amountVnd).toBe('-9007199254740993');
    expect(result.pagination).toEqual({
      limit: 1,
      hasNext: true,
      nextCursor: id,
    });
    expect(JSON.stringify(result)).not.toContain('private-marker');
    expect(f.entries).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: id, accountKind: 'OPERATING' },
        cursor: { id },
        skip: 1,
        take: 2,
      }),
    );
  });
  it('blocks old remaining debt even when it is exactly at the credit limit', async () => {
    const f = fixture();
    expect(await f.service.summary(actor)).toMatchObject({
      debtVnd: '100',
      depositBalanceVnd: '0',
      isOverLimit: false,
      isOverdue: true,
      isDebtBlocked: true,
    });
  });
  it('does not mark exactly seven business dates overdue', async () => {
    const f = fixture();
    f.balance.oldest = new Date('2026-10-29T02:00:00Z');
    expect(await f.service.summary(actor)).toMatchObject({
      isOverdue: false,
      isDebtBlocked: false,
    });
  });
  it('returns no debt age for a credit balance', async () => {
    const f = fixture();
    f.balance.amount = '200';
    expect(await f.service.summary(actor)).toMatchObject({
      debtVnd: '0',
      oldestUnpaidAt: null,
      isDebtBlocked: false,
    });
  });
  it('denies another seller and Seller Staff before a financial query', async () => {
    const f = fixture();
    await expect(f.service.summary(actor, 'other')).rejects.toMatchObject({
      category: 'AUTHORIZATION',
    });
    await expect(
      f.service.entries({ ...actor, roles: ['SELLER_STAFF'] }, { limit: 20 }),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });
  it('requires an explicit authorized seller target for platform finance', async () => {
    const f = fixture();
    await expect(
      f.service.summary({
        ...actor,
        actorScope: 'PLATFORM',
        tenantId: null,
        roles: ['ORCA_ACCOUNTANT'],
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SELLER_TARGET_REQUIRED' });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });
});
