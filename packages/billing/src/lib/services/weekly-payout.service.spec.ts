import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';

import { BillingClock } from './billing-clock';
import { WeeklyPayoutService } from './weekly-payout.service';

const tenantId = '10120001-0000-4000-8000-000000000001';
const id = '10120002-0000-4000-8000-000000000001';
const cutoff = new Date('2026-11-01T23:00:00Z');
const deadline = new Date('2026-11-03T17:00:00Z');
const source = (amount: string, entryType = 'COD_CREDIT') => ({
  id,
  signedAmountVnd: new Prisma.Decimal(amount),
  entryType,
  sourceType: 'SYNTHETIC_VERIFIED_SOURCE',
  orcaPayoutLineLedgerEntryId: [],
});
async function fixture() {
  const tx = {
    $queryRaw: jest
      .fn()
      .mockImplementation(async (sql: TemplateStringsArray) =>
        sql.join('').includes('orca_payout_pending')
          ? [{ pending: false }]
          : [{ allowed: true }],
      ),
    $executeRaw: jest.fn(),
    payoutStatement: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([{ id }]),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    sellerLedgerEntry: {
      findMany: jest
        .fn()
        .mockResolvedValue([source('1000'), source('-100', 'FEE')]),
      aggregate: jest.fn().mockResolvedValue({
        _sum: { signedAmountVnd: new Prisma.Decimal('900') },
      }),
    },
    payoutLine: { createMany: jest.fn(), updateMany: jest.fn() },
    outboxEvent: { createMany: jest.fn() },
  };
  const db = {
    withSystemJobContext: jest.fn(
      async (
        _job: string,
        _action: string,
        run: (value: typeof tx) => Promise<unknown>,
      ) => run(tx),
    ),
  };
  const clock = { now: jest.fn(() => cutoff) };
  const module = await Test.createTestingModule({
    providers: [
      WeeklyPayoutService,
      { provide: PrismaService, useValue: db },
      { provide: BillingClock, useValue: clock },
    ],
  }).compile();
  return { tx, db, clock, service: module.get(WeeklyPayoutService) };
}
describe('WeeklyPayoutService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('freezes a Monday snapshot, traceable source lines and outbox without charging fees again', async () => {
    const f = await fixture();

    const result = await f.service.generate(tenantId);
    expect(result).toMatchObject({
      isReplay: false,
      statementId: expect.any(String),
    });
    expect(f.tx.payoutStatement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId,
        status: 'DRAFT',
        cutoffAt: cutoff,
        reviewDeadlineAt: deadline,
        eligibleAmountVnd: new Prisma.Decimal('900'),
      }),
    });
    expect(f.tx.payoutLine.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          includedAmountVnd: new Prisma.Decimal('1000'),
          tenantId,
        }),
        expect.objectContaining({
          includedAmountVnd: new Prisma.Decimal('-100'),
          tenantId,
        }),
      ],
    });
    expect(f.tx.outboxEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ type: 'payout.generated' }),
        expect.objectContaining({ type: 'payout.sent' }),
      ],
    });
    expect(f.db.withSystemJobContext).toHaveBeenCalledWith(
      'billing_payout',
      'finance.create',
      expect.any(Function),
      expect.objectContaining({ tenantId }),
    );
  });
  it('replays a frozen period without recapturing or sending another event', async () => {
    const f = await fixture();
    f.tx.payoutStatement.findUnique.mockResolvedValue({ id });

    await expect(f.service.generate(tenantId)).resolves.toEqual({
      statementId: id,
      isReplay: true,
    });
    expect(f.tx.sellerLedgerEntry.findMany).not.toHaveBeenCalled();
    expect(f.tx.payoutStatement.create).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('sends the frozen lines atomically and exposes unfinished reconciliation without blocking', async () => {
    const f = await fixture();
    f.tx.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) => {
      const text = sql.join('');
      if (text.includes('orca_payout_pending_recon')) return [{ count: 2 }];
      if (text.includes('orca_payout_pending')) return [{ pending: false }];
      return [{ allowed: true }];
    });

    await f.service.generate(tenantId);

    expect(f.tx.payoutStatement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ pendingReconBatchCount: 2 }),
    });
    expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
      where: { id: expect.any(String) },
      data: {
        status: 'SENT',
        sentAt: cutoff,
        version: { increment: 1 },
      },
    });
    expect(f.tx.payoutLine.createMany.mock.invocationCallOrder[0]).toBeLessThan(
      f.tx.payoutStatement.update.mock.invocationCallOrder[0] ?? 0,
    );
    expect(
      f.tx.payoutStatement.update.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.tx.outboxEvent.createMany.mock.invocationCallOrder[0] ?? 0,
    );
  });
  it('defers a missed window instead of fabricating past Owner review', async () => {
    const f = await fixture();
    f.clock.now.mockReturnValue(deadline);

    await expect(f.service.generate(tenantId)).resolves.toBeNull();
    expect(f.db.withSystemJobContext).not.toHaveBeenCalled();
  });
  it('rejects a forged worker principal before snapshot writes', async () => {
    const f = await fixture();
    f.tx.$queryRaw.mockResolvedValue([{ allowed: false }]);

    await expect(f.service.generate(tenantId)).rejects.toMatchObject({
      category: 'AUTHORIZATION',
      code: 'COMMERCIAL.BILLING_WORKER_REQUIRED',
    });
    expect(f.tx.payoutStatement.create).not.toHaveBeenCalled();
  });
  it('retries unfinished financial source posting instead of freezing an incomplete statement', async () => {
    const f = await fixture();
    f.tx.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) =>
      sql.join('').includes('orca_payout_pending')
        ? [{ pending: true }]
        : [{ allowed: true }],
    );

    await expect(f.service.generate(tenantId)).rejects.toMatchObject({
      code: 'COMMERCIAL.PAYOUT_SOURCES_PENDING',
      retryable: true,
    });
    expect(f.tx.payoutLine.createMany).not.toHaveBeenCalled();
    expect(f.tx.payoutStatement.create).not.toHaveBeenCalled();
  });
  it('does not turn payment overpayment into a withdrawable wallet', async () => {
    const f = await fixture();
    f.tx.sellerLedgerEntry.findMany.mockResolvedValue([
      source('900', 'PAYMENT'),
    ]);

    await f.service.generate(tenantId);
    expect(f.tx.payoutStatement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        closingBalanceVnd: new Prisma.Decimal('900'),
        eligibleAmountVnd: new Prisma.Decimal('0'),
      }),
    });
  });
  it.each([8000, 8001, 10000, 10001])(
    'keeps the capture boundary and operational warning for %i rows',
    async (count) => {
      const f = await fixture();
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      f.tx.sellerLedgerEntry.findMany.mockResolvedValue(
        Array.from({ length: count }, () => source('1')),
      );

      if (count > 10000) {
        await expect(f.service.generate(tenantId)).rejects.toMatchObject({
          code: 'COMMERCIAL.PAYOUT_CAPTURE_LIMIT',
        });
        expect(f.tx.payoutStatement.create).not.toHaveBeenCalled();
        expect(f.tx.payoutLine.createMany).not.toHaveBeenCalled();
        expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
      } else await f.service.generate(tenantId);
      expect(warn).toHaveBeenCalledTimes(count > 8000 ? 1 : 0);
      if (count > 8000)
        expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({
            tenantId,
            code: 'COMMERCIAL.PAYOUT_CAPTURE_NEAR_LIMIT',
            capturedRowCount: count,
            captureLimit: 10000,
          }),
        );
    },
  );
  it.each(['DRAFT', 'SENT'])(
    'reviews expired %s without auto-approving or transferring funds',
    async (status) => {
      const f = await fixture();
      f.clock.now.mockReturnValue(deadline);
      f.tx.payoutStatement.findFirst.mockResolvedValue({
        id,
        status,
        reviewDeadlineAt: deadline,
      });

      await expect(f.service.review(tenantId)).resolves.toEqual({
        reviewed: 1,
      });
      expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
        where: { id },
        data: expect.objectContaining({
          status: status === 'DRAFT' ? 'CLOSED' : 'AUTO_CONFIRMED',
          version: { increment: 1 },
        }),
      });
      expect(f.tx.payoutLine.updateMany).toHaveBeenCalledTimes(
        status === 'DRAFT' ? 1 : 2,
      );
      if (status === 'SENT') {
        expect(f.tx.payoutLine.updateMany).toHaveBeenCalledWith({
          where: {
            tenantId,
            statementId: id,
            lineStatus: 'ELIGIBLE',
            orcaPayoutDisputePayoutLineId: { some: { status: 'OPEN' } },
          },
          data: { lineStatus: 'DEFERRED' },
        });
        expect(f.tx.payoutLine.updateMany).toHaveBeenCalledWith({
          where: {
            tenantId,
            statementId: id,
            lineStatus: 'ELIGIBLE',
            orcaPayoutDisputePayoutLineId: { none: { status: 'OPEN' } },
          },
          data: { lineStatus: 'CONFIRMED' },
        });
      }
      expect(f.tx.outboxEvent.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            type:
              status === 'DRAFT'
                ? 'payout.unsent_expired'
                : 'payout.auto_confirmed',
          }),
        ],
      });
    },
  );
  it('ignores an already reviewed statement after the worker reloads it', async () => {
    const f = await fixture();
    f.clock.now.mockReturnValue(deadline);
    f.tx.payoutStatement.findFirst.mockResolvedValue(null);

    await expect(f.service.review(tenantId)).resolves.toEqual({ reviewed: 0 });
    expect(f.tx.payoutStatement.update).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
});
