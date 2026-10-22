import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { UnrecoverableError } from 'bullmq';

import { PrismaService } from '@orca/db';

import {
  BillingSellerDiscovery,
  INVOICE_BILLING_QUEUE,
  InvoiceBillingProcessor,
} from './billing-cycle-worker.module';
import { MonthlyInvoiceService } from './services/monthly-invoice.service';

describe('InvoiceBillingProcessor', () => {
  async function fixture() {
    const monthly = {
      subscribe: jest.fn(async () => 'subscription'),
      close: jest.fn(),
    };
    const discovery = { enqueue: jest.fn(async () => 2) };
    const module = await Test.createTestingModule({
      providers: [
        InvoiceBillingProcessor,
        { provide: getQueueToken(INVOICE_BILLING_QUEUE), useValue: {} },
        { provide: BillingSellerDiscovery, useValue: discovery },
        { provide: MonthlyInvoiceService, useValue: monthly },
      ],
    }).compile();
    return {
      module,
      monthly,
      discovery,
      processor: module.get(InvoiceBillingProcessor),
    };
  }

  it('creates only the scheduled subscription and leaves SERVICE closure to the Accountant', async () => {
    const f = await fixture();
    try {
      const tenantId = '00000001-0000-4000-8000-000000000001';
      expect(
        await f.processor.process({ name: 'seller', data: { tenantId } }),
      ).toEqual({ subscription: 'subscription' });
      expect(f.monthly.subscribe).toHaveBeenCalledWith(tenantId);
      expect(f.monthly.close).not.toHaveBeenCalled();
    } finally {
      await f.module.close();
    }
  });

  it('queues seller work without issuing or closing documents in the sweep', async () => {
    const f = await fixture();
    try {
      expect(await f.processor.process({ name: 'sweep', data: {} })).toEqual({
        queued: 2,
      });
      expect(f.monthly.subscribe).not.toHaveBeenCalled();
      expect(f.monthly.close).not.toHaveBeenCalled();
    } finally {
      await f.module.close();
    }
  });

  it('accepts canonical UUIDs without restricting persisted seller IDs to version 4', async () => {
    const f = await fixture();
    const tenantId = '10220001-0000-7000-8000-000000000001';
    try {
      await expect(
        f.processor.process({ name: 'seller', data: { tenantId } }),
      ).resolves.toEqual({ subscription: 'subscription' });
      expect(f.monthly.subscribe).toHaveBeenCalledWith(tenantId);
    } finally {
      await f.module.close();
    }
  });

  it.each([
    'invalid',
    '------------------------------------',
    'a'.repeat(36),
    '000000010000-4000-8000-000000000001',
  ])(
    'rejects invalid seller UUID %s without retrying or posting money',
    async (tenantId) => {
      const f = await fixture();
      try {
        await expect(
          f.processor.process({ name: 'seller', data: { tenantId } }),
        ).rejects.toBeInstanceOf(UnrecoverableError);
        expect(f.monthly.subscribe).not.toHaveBeenCalled();
        expect(f.monthly.close).not.toHaveBeenCalled();
      } finally {
        await f.module.close();
      }
    },
  );
});

describe('BillingSellerDiscovery', () => {
  it('enqueues bounded seller pages with unchanged retry policy and no missing sellers', async () => {
    const pages = [
      Array.from({ length: 100 }, (_, i) => ({ id: `seller-${i}` })),
      [{ id: 'seller-100' }],
      [],
    ];
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce(pages[0])
        .mockResolvedValueOnce(pages[1])
        .mockResolvedValueOnce(pages[2]),
    };
    const db = {
      withSystemJobContext: jest.fn(
        async (
          _kind: string,
          _action: string,
          run: (value: typeof tx) => Promise<unknown>,
        ) => run(tx),
      ),
    };
    const queue = { add: jest.fn(), addBulk: jest.fn().mockResolvedValue([]) };
    const module = await Test.createTestingModule({
      providers: [
        BillingSellerDiscovery,
        { provide: PrismaService, useValue: db },
      ],
    }).compile();
    try {
      await expect(
        module.get(BillingSellerDiscovery).enqueue(queue),
      ).resolves.toBe(101);
      expect(queue.add).not.toHaveBeenCalled();
      expect(queue.addBulk).toHaveBeenCalledTimes(2);
      expect(queue.addBulk.mock.calls[0]?.[0]).toHaveLength(100);
      expect(queue.addBulk.mock.calls[1]?.[0]).toEqual([
        {
          name: 'seller',
          data: { tenantId: 'seller-100' },
          opts: {
            attempts: 5,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: 500,
            removeOnFail: 500,
          },
        },
      ]);
      expect(tx.$queryRaw.mock.calls.map((call) => call[1])).toEqual([
        null,
        'seller-99',
        'seller-100',
      ]);
      expect(db.withSystemJobContext).toHaveBeenCalledWith(
        'billing_schedule',
        'finance.read',
        expect.any(Function),
      );
    } finally {
      await module.close();
    }
  });

  it('propagates enqueue failure instead of reporting a successful sweep', async () => {
    const db = {
      withSystemJobContext: jest.fn().mockResolvedValue([{ id: 'seller-1' }]),
    };
    const failure = new Error('synthetic queue outage');
    const queue = {
      add: jest.fn().mockRejectedValue(failure),
      addBulk: jest.fn().mockRejectedValue(failure),
    };
    const module = await Test.createTestingModule({
      providers: [
        BillingSellerDiscovery,
        { provide: PrismaService, useValue: db },
      ],
    }).compile();
    try {
      await expect(
        module.get(BillingSellerDiscovery).enqueue(queue),
      ).rejects.toBe(failure);
      expect(db.withSystemJobContext).toHaveBeenCalledTimes(1);
    } finally {
      await module.close();
    }
  });
});
