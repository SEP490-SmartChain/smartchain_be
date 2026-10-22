import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';

import { BillingClock } from './billing-clock';
import { DailyStorageService } from './daily-storage.service';

const tenantId = '10220001-0000-4000-8000-000000000001';
const contractId = '10220002-0000-4000-8000-000000000001';
const cutoffAt = new Date('2026-10-31T17:00:00Z');
const stock = (index: number) => ({
  warehouse_id: contractId,
  product_id: `10220003-0000-4000-8000-${String(index).padStart(12, '0')}`,
  qty: 3n,
  volume: new Prisma.Decimal('0.123456'),
  basis: [{ positionId: `position-${index}`, qty: 3 }],
});

async function fixture(rows: ReturnType<typeof stock>[]) {
  const tx = {
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce([{ allowed: true }])
      .mockResolvedValueOnce(rows),
    $executeRaw: jest.fn(),
    billingDailyRun: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    },
    sellerContract: {
      findMany: jest.fn().mockResolvedValue([{ id: contractId }]),
    },
    inventoryDailySnapshot: {
      create: jest.fn(),
      createMany: jest.fn(
        async (query: {
          data: Prisma.InventoryDailySnapshotCreateManyInput[];
        }) => ({ count: query.data.length }),
      ),
    },
    outboxEvent: { createMany: jest.fn() },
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
  const module = await Test.createTestingModule({
    providers: [
      DailyStorageService,
      { provide: PrismaService, useValue: db },
      { provide: BillingClock, useValue: { now: () => cutoffAt } },
    ],
  }).compile();
  return { module, db, tx, service: module.get(DailyStorageService) };
}

describe('DailyStorageService.capture', () => {
  it('captures 5,000 SKU rows in bulk while retaining exact volume and one seller/day intent', async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => stock(i));
    const f = await fixture(rows);
    try {
      const result = await f.service.capture(tenantId);

      expect(result).toMatchObject({ snapshotCount: 5000, isReplay: false });
      expect(f.tx.inventoryDailySnapshot.create).not.toHaveBeenCalled();
      expect(f.tx.inventoryDailySnapshot.createMany).toHaveBeenCalledTimes(1);
      const snapshots =
        f.tx.inventoryDailySnapshot.createMany.mock.calls[0]?.[0]?.data;
      expect(snapshots).toHaveLength(5000);
      expect(snapshots?.[4999]).toMatchObject({
        tenantId,
        businessDate: new Date('2026-11-01'),
        cutoffAt,
        productId: rows[4999]?.product_id,
        accountableQty: 3,
        skuVolumeM3: new Prisma.Decimal('0.041152'),
        accountableVolumeM3: new Prisma.Decimal('0.123456'),
        sourceBasis: {
          runId: result?.id,
          contractId,
          positions: rows[4999]?.basis,
        },
      });
      expect(new Set(snapshots?.map((row) => row.id)).size).toBe(5000);
      expect(f.tx.billingDailyRun.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          snapshotIds: snapshots?.map((row) => row.id),
        }),
      });
      expect(f.tx.outboxEvent.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            aggregateId: result?.id,
            payload: expect.objectContaining({
              qty: '617.28',
              refId: result?.id,
            }),
          }),
        ],
      });
      expect(f.db.withSystemJobContext).toHaveBeenCalledTimes(1);
    } finally {
      await f.module.close();
    }
  });

  it('rejects an out-of-range final quantity before writing any snapshot or billing intent', async () => {
    const f = await fixture([stock(1), { ...stock(2), qty: 2147483648n }]);
    try {
      await expect(f.service.capture(tenantId)).rejects.toMatchObject({
        code: 'COMMERCIAL.BILLING_QUANTITY_RANGE',
      });
      expect(f.tx.inventoryDailySnapshot.create).not.toHaveBeenCalled();
      expect(f.tx.inventoryDailySnapshot.createMany).not.toHaveBeenCalled();
      expect(f.tx.billingDailyRun.create).not.toHaveBeenCalled();
      expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
    } finally {
      await f.module.close();
    }
  });

  it('records an empty cutoff without a snapshot insert or pricing intent', async () => {
    const f = await fixture([]);
    try {
      await expect(f.service.capture(tenantId)).resolves.toMatchObject({
        snapshotCount: 0,
      });
      expect(f.tx.inventoryDailySnapshot.createMany).not.toHaveBeenCalled();
      expect(f.tx.billingDailyRun.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ snapshotIds: [] }),
      });
      expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
    } finally {
      await f.module.close();
    }
  });
});
