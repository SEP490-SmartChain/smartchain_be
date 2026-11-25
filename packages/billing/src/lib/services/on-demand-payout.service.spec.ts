import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import type { AuthPrincipal, AuthRole } from '@orca/iam';

import { BillingClock } from './billing-clock';
import { OnDemandPayoutService } from './on-demand-payout.service';

const tenantId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';
const operationKey = '00000000-0000-4000-8000-000000000003';
const now = new Date('2026-11-24T08:00:00Z');
const money = (value: string) => new Prisma.Decimal(value);

function actor(role: AuthRole): AuthPrincipal {
  return {
    actorScope: role.startsWith('SELLER_') ? 'TENANT' : 'PLATFORM',
    tenantId: role.startsWith('SELLER_') ? tenantId : null,
    userId,
    sessionId: userId,
    email: 'synthetic@example.test',
    roles: [role],
    permissions: [],
    fullName: 'Synthetic',
    phone: null,
    avatarUrl: null,
  };
}
const accountant = actor('ORCA_ACCOUNTANT');

function entry(id: string, amount: string, entryType = 'COD_CREDIT') {
  return {
    id,
    signedAmountVnd: money(amount),
    entryType,
    sourceType:
      entryType === 'COD_CREDIT' ? 'RECONCILIATION_POSTING' : 'BILLABLE_EVENT',
    orcaPayoutLineLedgerEntryId: [],
  };
}
function command(overrides: Record<string, string> = {}) {
  return {
    operationKey,
    periodFrom: '2026-11-24T00:00:00+07:00',
    periodTo: '2026-11-24T15:00:00+07:00',
    ...overrides,
  };
}

async function fixture(
  sources = [entry('e1', '150000'), entry('e2', '-19000', 'FEE')],
  closing = '112000',
) {
  const tx = {
    $executeRaw: jest.fn(),
    payoutOperation: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    },
    sellerLedgerEntry: {
      findMany: jest.fn().mockResolvedValue(sources),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _sum: { signedAmountVnd: money(closing) } }),
    },
    payoutStatement: {
      aggregate: jest.fn().mockResolvedValue({ _max: { revision: null } }),
      create: jest.fn(),
      update: jest.fn(),
    },
    payoutLine: { createMany: jest.fn() },
    outboxEvent: { createMany: jest.fn() },
  };
  const db = {
    withOrcaActor: jest.fn(
      async (_context: unknown, run: (value: typeof tx) => Promise<unknown>) =>
        run(tx),
    ),
  };
  const module = await Test.createTestingModule({
    providers: [
      OnDemandPayoutService,
      { provide: PrismaService, useValue: db },
      { provide: BillingClock, useValue: { now: () => now } },
    ],
  }).compile();
  return { tx, db, service: module.get(OnDemandPayoutService) };
}

describe('OnDemandPayoutService.create', () => {
  it('stores a nonempty exclusive calendar period for a partial Vietnam day without extending the cutoff', async () => {
    const f = await fixture();

    await f.service.create(accountant, tenantId, command());

    expect(f.tx.payoutStatement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        periodStart: new Date('2026-11-24T00:00:00Z'),
        periodEnd: new Date('2026-11-25T00:00:00Z'),
        cutoffAt: new Date('2026-11-24T08:00:00Z'),
      }),
    });
  });

  it('preserves an exclusive Vietnam midnight end rather than adding another calendar day', async () => {
    const f = await fixture();

    await f.service.create(
      accountant,
      tenantId,
      command({
        periodTo: '2026-11-24T00:00:00+07:00',
        periodFrom: '2026-11-23T00:00:00+07:00',
      }),
    );

    expect(f.tx.payoutStatement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        periodStart: new Date('2026-11-23T00:00:00Z'),
        periodEnd: new Date('2026-11-24T00:00:00Z'),
        cutoffAt: new Date('2026-11-23T17:00:00Z'),
      }),
    });
  });
  it('sends an ON_DEMAND statement for the period capped by balance and proceeds', async () => {
    const f = await fixture();

    const result = await f.service.create(accountant, tenantId, command());

    expect(result).toEqual({
      statementId: expect.any(String),
      status: 'SENT',
      version: 2,
    });
    expect(f.tx.sellerLedgerEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId,
          postedAt: {
            gte: new Date('2026-11-23T17:00:00Z'),
            lt: new Date('2026-11-24T08:00:00Z'),
          },
        }),
      }),
    );
    expect(f.tx.payoutStatement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        cycleKind: 'ON_DEMAND',
        status: 'DRAFT',
        revision: 1,
        cutoffAt: new Date('2026-11-24T08:00:00Z'),
        eligibleAmountVnd: money('112000'),
        closingBalanceVnd: money('112000'),
        openingBalanceVnd: money('-19000'),
        reviewDeadlineAt: new Date('2026-12-01T08:00:00Z'),
      }),
    });
    expect(f.tx.payoutLine.createMany.mock.calls[0][0].data).toHaveLength(2);
    expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
      where: { id: result.statementId },
      data: { status: 'SENT', sentAt: now, version: { increment: 1 } },
    });
    expect(f.tx.outboxEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ type: 'payout.generated' }),
        expect.objectContaining({ type: 'payout.sent' }),
      ],
    });
  });

  it('rejects with COMMERCIAL.ON_DEMAND_PERIOD_INVALID when the period ends in the future', async () => {
    const f = await fixture();

    await expect(
      f.service.create(
        accountant,
        tenantId,
        command({ periodTo: '2026-11-24T16:00:00+07:00' }),
      ),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.ON_DEMAND_PERIOD_INVALID' });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });

  it('rejects with COMMERCIAL.ON_DEMAND_PERIOD_INVALID when the period is reversed', async () => {
    const f = await fixture();

    await expect(
      f.service.create(
        accountant,
        tenantId,
        command({ periodFrom: '2026-11-24T15:00:00+07:00' }),
      ),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.ON_DEMAND_PERIOD_INVALID' });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });

  it('rejects with COMMERCIAL.ON_DEMAND_NOTHING_TO_SETTLE when every entry is already settled', async () => {
    const f = await fixture([]);

    await expect(
      f.service.create(accountant, tenantId, command()),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.ON_DEMAND_NOTHING_TO_SETTLE' });
    expect(f.tx.payoutStatement.create).not.toHaveBeenCalled();
  });

  it('pays nothing when older debt exceeds the proceeds of the period', async () => {
    const f = await fixture(undefined, '-5000');

    await f.service.create(accountant, tenantId, command());

    expect(f.tx.payoutStatement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ eligibleAmountVnd: money('0') }),
    });
  });

  it('replays the same operation without creating a second statement', async () => {
    const f = await fixture();
    await f.service.create(accountant, tenantId, command());
    const stored = f.tx.payoutOperation.create.mock.calls[0][0].data;
    f.tx.payoutOperation.findUnique.mockResolvedValue(stored);
    f.tx.payoutStatement.create.mockClear();

    await expect(
      f.service.create(accountant, tenantId, command()),
    ).resolves.toMatchObject({ status: 'SENT', version: 2 });
    expect(f.tx.payoutStatement.create).not.toHaveBeenCalled();
  });

  it('rejects with COMMERCIAL.PAYOUT_OPERATION_CONFLICT when the key is reused for another period', async () => {
    const f = await fixture();
    await f.service.create(accountant, tenantId, command());
    const stored = f.tx.payoutOperation.create.mock.calls[0][0].data;
    f.tx.payoutOperation.findUnique.mockResolvedValue(stored);
    f.tx.payoutStatement.create.mockClear();

    await expect(
      f.service.create(
        accountant,
        tenantId,
        command({ periodFrom: '2026-11-23T00:00:00+07:00' }),
      ),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_OPERATION_CONFLICT' });
    expect(f.tx.payoutStatement.create).not.toHaveBeenCalled();
  });

  it.each(['SELLER_OWNER', 'OPS_DISPATCHER'] as const)(
    'rejects with COMMERCIAL.ACCOUNTANT_REQUIRED for %s',
    async (role) => {
      const f = await fixture();

      await expect(
        f.service.create(actor(role), tenantId, command()),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.ACCOUNTANT_REQUIRED' });
      expect(f.db.withOrcaActor).not.toHaveBeenCalled();
    },
  );
});
