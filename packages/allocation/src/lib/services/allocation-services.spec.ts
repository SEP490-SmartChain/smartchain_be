import 'reflect-metadata';
import type { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  InventoryFacade,
  AllocationStockReader,
  PickShortageInventoryService,
} from '@orca/inventory';
import {
  AllocationPolicyPort,
  ApplicationError,
  type RealtimeEventBusPort,
} from '@orca/shared';
import { AllocationRelay } from '../allocation-worker.module';
import { newPickEvidence } from '../domain/pick-evidence';
import { AllocationService } from './allocation.service';
import { PickingService } from './picking.service';
import { PickWaveRequestService } from './pick-wave-request.service';

const tenantId = '00000000-0000-4000-8000-000000000001',
  warehouseId = '00000000-0000-4000-8000-000000000002',
  actor = '00000000-0000-4000-8000-000000000003';
const context = (
  action:
    | 'execution.read'
    | 'execution.create'
    | 'execution.update'
    | 'inventory.update',
): OrcaRlsContext => ({
  actorScope: 'PLATFORM',
  platformUserId: actor,
  warehouseId,
  action,
});
const input = {
  clientScanId: tenantId,
  assigneeId: actor,
  cutoffAt: '2026-10-20T02:00:00Z',
};
const scan = {
  clientScanId: tenantId,
  expectedVersion: 1,
  binScan: 'BIN',
  skuScan: 'SKU',
  lotScan: 'LOT',
  qty: 1,
};
const line = {
  id: 'line',
  tenantId,
  warehouseId,
  version: 1,
  allocatedQty: 2,
  pickedQty: 0,
  pickWaveId: 'wave',
  productId: 'product',
  stockId: 'stock',
  orcaBin: { code: 'BIN' },
  orcaProduct: { sku: 'SKU', name: 'Rice' },
  orcaLot: { lotCode: 'LOT' },
  orcaPickWave: { assignedToPlatformUserId: actor, status: 'ASSIGNED' },
  orcaInventoryReservationFulfillmentItemLotId: [
    { id: 'hold', qty: 2, consumedQty: 0, status: 'PICK_ASSIGNED' },
  ],
  orcaFulfillmentItem: {
    id: 'item',
    fulfillmentOrderId: 'parcel',
    fulfillmentOrder: {
      status: 'PICK_ASSIGNED',
      parentOrderId: 'order',
      sequenceNo: 1,
      parentOrder: { externalOrderCode: 'ORDER-1' },
    },
  },
};
const expired = {
  id: 'expired',
  productId: 'product',
  qty: 1,
  orcaFulfillmentItemLot: { fulfillmentItemId: 'item' },
};
function fixture(realtime?: RealtimeEventBusPort) {
  const tables = {
    order: { findFirst: jest.fn(), update: jest.fn() },
    warehouse: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: warehouseId, provinceCode: '01', region: 'NORTH' },
        ]),
    },
    fulfillmentOrder: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({ id: 'parcel' }),
      create: jest.fn(),
      update: jest.fn(),
    },
    fulfillmentOrderItem: {
      findMany: jest.fn().mockResolvedValue([{ id: 'item', qty: 2 }]),
      create: jest.fn(),
    },
    dispatchDecision: { create: jest.fn() },
    orderStatusHistory: { createMany: jest.fn() },
    outboxEvent: { createMany: jest.fn() },
    inventoryReservation: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
    },
    inventoryOperationRecord: { findMany: jest.fn().mockResolvedValue([]) },
    fulfillmentItemLot: {
      findFirst: jest.fn().mockResolvedValue(line),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    pickWave: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'wave',
        waveCode: 'PICK',
        assignedToPlatformUserId: actor,
        status: 'ASSIGNED',
      }),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'wave', status: 'ASSIGNED' }),
      update: jest.fn(),
    },
    pickOperation: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }: { data: { result: unknown } }) => data),
    },
    operationalException: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
    },
    pickConfirmation: { create: jest.fn().mockResolvedValue({ id: 'proof' }) },
    inventoryStock: {
      groupBy: jest.fn().mockResolvedValue([{ lotId: 'lot' }]),
    },
    shipment: {
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const raw = jest.fn().mockResolvedValue([
    {
      allowed: true,
      eligible: true,
      manager: true,
      staff: true,
      warehouse: true,
      parentOrderId: 'order',
      externalOrderCode: 'ORDER-1',
    },
  ]);
  const execute = jest.fn().mockResolvedValue(1),
    unsafe = jest.fn();
  // Only the persistence boundary is faked. Database/RLS semantics are covered by the PG suite.
  const tx = {
    ...tables,
    $queryRaw: raw,
    $executeRaw: execute,
    $executeRawUnsafe: unsafe,
  } as unknown as Prisma.TransactionClient;
  const db = {
    withOrcaContext: jest.fn(
      async (
        _: OrcaRlsContext,
        work: (tx: Prisma.TransactionClient) => Promise<unknown>,
      ) => work(tx),
    ),
    withSystemJobContext: jest.fn(
      async (
        _job: string,
        _action: string,
        work: (tx: Prisma.TransactionClient) => Promise<unknown>,
      ) => work(tx),
    ),
  };
  const inventory = {
    reserveFefo: jest.fn().mockResolvedValue([
      {
        reservationId: 'new',
        fulfillmentItemLotId: 'new-line',
        lotId: 'lot',
        binId: 'bin',
        qty: 1,
        stockId: 'stock',
        onHandQty: 3,
        reservedQty: 1,
        expiresAt: null,
      },
    ]),
    consume: jest.fn(),
  };
  const shortInventory = { request: jest.fn() };
  const stock = {
    readCostInputs: jest.fn().mockResolvedValue([
      {
        warehouseId,
        productId: 'product',
        lotId: 'lot',
        qty: 10,
        remainingDays: 12,
        unitCostVnd: '9000',
        dailyVelocity: '1',
        hasSufficientHistory: true,
        modelVersion: '30D_BASELINE',
      },
    ]),
    read: jest
      .fn()
      .mockResolvedValue([
        { warehouseId, productId: 'product', qty: 10, expiresOn: '2026-11-01' },
      ]),
  };
  const policy = {
    evaluate: jest.fn().mockResolvedValue({
      strategy: 'NEAREST_WAREHOUSE',
      ruleId: null,
      ruleVersion: null,
    }),
  };
  const costs = {
    estimate: jest.fn().mockResolvedValue({
      sellVnd: '1000',
      tariffVersionId: 'tariff',
      lineId: 'rate',
    }),
  };
  const config = new ConfigService();
  const evidenceStorage = {
    verify: jest.fn().mockResolvedValue(undefined),
    signUpload: jest.fn(),
    signDownload: jest.fn(),
  };
  const picking = new PickingService(
    db as unknown as PrismaService,
    inventory as unknown as InventoryFacade,
    shortInventory as PickShortageInventoryService,
    evidenceStorage,
  );
  const allocation = new AllocationService(
    db as unknown as PrismaService,
    inventory as unknown as InventoryFacade,
    stock as unknown as AllocationStockReader,
    policy as AllocationPolicyPort,
    config,
  );
  const requests = new PickWaveRequestService(
    db as unknown as PrismaService,
    picking,
    realtime,
  );
  const order = {
    id: 'order',
    tenantId,
    status: 'VALIDATED',
    holdReason: null,
    backorderSince: null,
    kind: 'SALES',
    toProvinceCode: '01',
    toWardCode: 'ward',
    collectionMode: 'LEGACY',
    codAmount: new Prisma.Decimal(200000),
    shippingFeePayer: 'RECIPIENT',
    customerShippingFee: new Prisma.Decimal(30000),
    items: [
      {
        id: 'order-item',
        productId: 'product',
        qty: 2,
        unitPrice: new Prisma.Decimal(100000),
        product: {
          weightG: 100,
          lengthCm: new Prisma.Decimal(1),
          widthCm: new Prisma.Decimal(1),
          heightCm: new Prisma.Decimal(1),
        },
      },
    ],
  };
  tables.order.findFirst.mockResolvedValue(order);
  return {
    ...tables,
    evidenceStorage,
    raw,
    execute,
    unsafe,
    db,
    inventory,
    shortInventory,
    stock,
    policy,
    costs,
    config,
    picking,
    allocation,
    requests,
    orderData: order,
  };
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-10-20T03:00:00Z'));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('allocation use-case branching and recovery', () => {
  it('keeps a named-warehouse withdrawal independent of TOTAL_COST sales risk inputs', async () => {
    const f = fixture();
    f.order.findFirst.mockResolvedValue({
      ...f.orderData,
      kind: 'WITHDRAWAL',
      requestedWarehouseId: warehouseId,
      requestedLotId: 'named',
      codAmount: new Prisma.Decimal(0),
      shippingFeePayer: 'SENDER',
    });
    f.policy.evaluate.mockResolvedValue({ strategy: 'TOTAL_COST' });
    f.stock.readCostInputs.mockResolvedValue([]);

    await f.allocation.allocate(tenantId, 'order');

    expect(f.fulfillmentOrder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ warehouseId }),
    });
    expect(f.stock.readCostInputs).not.toHaveBeenCalled();
  });
  it('uses the nearest stocked warehouse for legacy TOTAL_COST without estimating freight', async () => {
    const f = fixture();
    f.order.findFirst.mockResolvedValue({
      ...f.orderData,
      items: [{ ...f.orderData.items[0], qty: 10 }],
    });
    f.warehouse.findMany.mockResolvedValue([
      { id: warehouseId, provinceCode: '01', region: 'NORTH' },
      { id: 'DN', provinceCode: '48', region: 'CENTRAL' },
    ]);
    f.stock.read.mockResolvedValue([
      { warehouseId, productId: 'product', qty: 20, expiresOn: '2027-01-01' },
      {
        warehouseId: 'DN',
        productId: 'product',
        qty: 20,
        expiresOn: '2026-11-09',
      },
    ]);
    f.stock.readCostInputs.mockResolvedValue([
      {
        warehouseId,
        productId: 'product',
        lotId: 'HN',
        qty: 20,
        remainingDays: 90,
        unitCostVnd: '9000',
        dailyVelocity: '2',
        hasSufficientHistory: true,
        modelVersion: '30D_BASELINE',
      },
      {
        warehouseId: 'DN',
        productId: 'product',
        lotId: 'DN',
        qty: 20,
        remainingDays: 20,
        unitCostVnd: '9000',
        dailyVelocity: '0.5',
        hasSufficientHistory: true,
        modelVersion: '30D_BASELINE',
      },
    ]);
    f.policy.evaluate.mockResolvedValue({ strategy: 'TOTAL_COST' });
    f.costs.estimate.mockImplementation(
      async (unused: unknown, input: { warehouseId: string }) => ({
        sellVnd: input.warehouseId === 'DN' ? '33000' : '20000',
        tariffVersionId: 'tariff',
        lineId: 'rate',
      }),
    );

    await f.allocation.allocate(tenantId, 'order');

    expect(f.fulfillmentOrder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ warehouseId }),
    });
    expect(f.dispatchDecision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        snapshot: expect.objectContaining({
          version: 1,
        }),
      }),
    });
  });

  it('allocates expiring stock without requiring a declared cost basis', async () => {
    const f = fixture();
    f.policy.evaluate.mockResolvedValue({ strategy: 'TOTAL_COST' });
    f.stock.readCostInputs.mockResolvedValue([
      {
        warehouseId,
        productId: 'product',
        lotId: 'lot',
        qty: 10,
        remainingDays: 12,
        unitCostVnd: null,
        dailyVelocity: '1',
        hasSufficientHistory: true,
        modelVersion: '30D_BASELINE',
      },
    ]);

    await f.allocation.allocate(tenantId, 'order');

    expect(f.inventory.reserveFefo).toHaveBeenCalled();
    expect(f.stock.readCostInputs).not.toHaveBeenCalled();
    expect(f.costs.estimate).not.toHaveBeenCalled();
  });
  it.each([
    null,
    { status: 'CANCELLED' },
    { status: 'ON_HOLD' },
    { status: 'VALIDATED', holdReason: 'COD_HOLD' },
  ])('leaves ineligible orders untouched: %j', async (patch) => {
    const f = fixture();
    f.order.findFirst.mockResolvedValue(
      patch ? { ...f.orderData, ...patch } : null,
    );
    await f.allocation.allocate(tenantId, 'order');
    expect(f.inventory.reserveFefo).not.toHaveBeenCalled();
    expect(f.order.update).not.toHaveBeenCalled();
  });
  it('does not create children when the seller gate refuses allocation', async () => {
    const f = fixture();
    f.raw.mockResolvedValue([{ allowed: false }]);
    await f.allocation.allocate(tenantId, 'order');
    expect(f.fulfillmentOrder.create).not.toHaveBeenCalled();
  });
  it('does not duplicate existing fulfillment', async () => {
    const f = fixture();
    f.fulfillmentOrder.count.mockResolvedValue(1);
    await f.allocation.allocate(tenantId, 'order');
    expect(f.fulfillmentOrder.create).not.toHaveBeenCalled();
  });
  it('commits the reserve, COD and provenance before transitioning the parent', async () => {
    const f = fixture();
    await f.allocation.allocate(tenantId, 'order');
    expect(f.fulfillmentOrder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        codAmount: '230000',
        warehouseId,
        sequenceNo: 1,
      }),
    });
    expect(f.inventory.reserveFefo).toHaveBeenCalledWith(
      expect.objectContaining({ qty: 2, tenantId }),
      expect.objectContaining({ jobId: 'order', actorScope: 'SYSTEM' }),
      expect.anything(),
    );
    expect(f.dispatchDecision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ decisionReason: 'NEAREST_WAREHOUSE' }),
    });
    expect(f.order.update).toHaveBeenCalledWith({
      where: { id: 'order' },
      data: expect.objectContaining({ status: 'ALLOCATED' }),
    });
  });
  it('preserves direct recipient collection without adding freight twice', async () => {
    const f = fixture();
    f.order.findFirst.mockResolvedValue({
      ...f.orderData,
      collectionMode: 'DIRECT',
    });
    await f.allocation.allocate(tenantId, 'order');
    expect(f.fulfillmentOrder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ codAmount: '200000' }),
    });
  });
  it('keeps named-lot withdrawal at the requested warehouse', async () => {
    const f = fixture();
    f.order.findFirst.mockResolvedValue({
      ...f.orderData,
      kind: 'WITHDRAWAL',
      requestedWarehouseId: warehouseId,
      requestedLotId: 'named',
      codAmount: new Prisma.Decimal(0),
      shippingFeePayer: 'SENDER',
    });
    await f.allocation.allocate(tenantId, 'order');
    expect(f.inventory.reserveFefo).toHaveBeenCalledWith(
      expect.objectContaining({ requestedLotId: 'named' }),
      expect.anything(),
      expect.anything(),
    );
  });
  it('records BACKORDER with no reserve when eligible stock is insufficient', async () => {
    const f = fixture();
    f.stock.read.mockResolvedValue([]);
    await f.allocation.allocate(tenantId, 'order');
    expect(f.inventory.reserveFefo).not.toHaveBeenCalled();
    expect(f.order.update).toHaveBeenCalledWith({
      where: { id: 'order' },
      data: expect.objectContaining({ status: 'BACKORDER' }),
    });
  });
  it('does not reset backorder entry time on an unsuccessful retry', async () => {
    const f = fixture();
    f.order.findFirst.mockResolvedValue({
      ...f.orderData,
      status: 'BACKORDER',
      backorderSince: new Date('2026-10-01'),
    });
    f.stock.read.mockResolvedValue([]);
    await f.allocation.allocate(tenantId, 'order');
    expect(f.order.update).not.toHaveBeenCalled();
  });
  it('rolls back all parcel effects when FEFO loses a stock race', async () => {
    const f = fixture();
    f.inventory.reserveFefo.mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'INVENTORY.INSUFFICIENT_STOCK',
        message: 'stock race',
      }),
    );
    await f.allocation.allocate(tenantId, 'order');
    expect(f.unsafe).toHaveBeenCalledWith(
      'ROLLBACK TO SAVEPOINT allocation_stock',
    );
    expect(f.order.update).toHaveBeenCalledWith({
      where: { id: 'order' },
      data: expect.objectContaining({ status: 'BACKORDER' }),
    });
  });
  it('propagates infrastructure errors instead of marking a stock shortage', async () => {
    const f = fixture();
    f.inventory.reserveFefo.mockRejectedValue(
      new Error('test connection failure'),
    );
    await expect(f.allocation.allocate(tenantId, 'order')).rejects.toThrow(
      'test connection failure',
    );
    expect(f.order.update).not.toHaveBeenCalled();
  });
  it.each(['TOTAL_COST', 'EXPIRY_FIRST'])(
    'records the effective %s strategy',
    async (strategy) => {
      const f = fixture();
      f.policy.evaluate.mockResolvedValue({
        strategy,
        ruleId: 'rule',
        ruleVersion: 2,
      });
      await f.allocation.allocate(tenantId, 'order');
      expect(f.dispatchDecision.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          decisionReason:
            strategy === 'TOTAL_COST' ? 'NEAREST_WAREHOUSE' : strategy,
          ruleVersion: 2,
        }),
      });
    },
  );
  it('allocates without a tariff or carrier price before packing', async () => {
    const f = fixture();
    f.policy.evaluate.mockResolvedValue({ strategy: 'TOTAL_COST' });
    f.costs.estimate.mockResolvedValue(null);
    await f.allocation.allocate(tenantId, 'order');
    expect(f.inventory.reserveFefo).toHaveBeenCalled();
    expect(f.costs.estimate).not.toHaveBeenCalled();
  });
  it('rejects malformed province-region configuration before reserving', async () => {
    const f = fixture();
    jest.spyOn(f.config, 'get').mockReturnValue('{"01":"invalid"}');
    await expect(
      f.allocation.allocate(tenantId, 'order'),
    ).rejects.toMatchObject({ code: 'ALLOCATION.INVALID_REGION_CONFIG' });
    expect(f.inventory.reserveFefo).not.toHaveBeenCalled();
  });
  it('renews the exact expired hold and skips already journaled renewals', async () => {
    const f = fixture();
    f.order.findFirst.mockResolvedValue({
      ...f.orderData,
      status: 'ALLOCATED',
    });
    f.fulfillmentOrder.findMany.mockResolvedValue([
      { id: 'parcel', warehouseId },
    ]);
    f.inventoryReservation.findMany.mockResolvedValue([
      expired,
      { ...expired, id: 'done' },
    ]);
    f.inventoryOperationRecord.findMany.mockResolvedValue([
      { operationKey: 'renew:done' },
    ]);
    await f.allocation.allocate(tenantId, 'order');
    expect(f.inventory.reserveFefo).toHaveBeenCalledTimes(1);
    expect(f.inventory.reserveFefo).toHaveBeenCalledWith(
      expect.objectContaining({
        expiredReservationId: 'expired',
        operationKey: 'renew:expired',
        qty: 1,
      }),
      expect.objectContaining({ jobId: 'order' }),
      expect.anything(),
    );
    expect(f.fulfillmentOrder.create).not.toHaveBeenCalled();
  });
  it.each(['INVENTORY.INSUFFICIENT_STOCK', 'ALLOCATION.RENEWAL_UNAVAILABLE'])(
    'rolls back renewal and records review for %s',
    async (code) => {
      const f = fixture();
      f.order.findFirst.mockResolvedValue({
        ...f.orderData,
        status: 'ALLOCATED',
      });
      f.fulfillmentOrder.findMany.mockResolvedValue([
        { id: 'parcel', warehouseId },
      ]);
      f.inventoryReservation.findMany.mockResolvedValue([expired]);
      f.inventory.reserveFefo.mockRejectedValue(
        new ApplicationError({
          category: 'CONFLICT',
          code,
          message: 'test renewal failure',
        }),
      );
      await f.allocation.allocate(tenantId, 'order');
      expect(f.unsafe).toHaveBeenCalledWith(
        'ROLLBACK TO SAVEPOINT allocation_renewal',
      );
      expect(
        f.execute.mock.calls.some(([sql]) =>
          String(sql).includes('orca_allocation_renewal_failure'),
        ),
      ).toBe(true);
    },
  );
  it('persists exhausted worker failure using the exact parent scope', async () => {
    const f = fixture();
    await f.allocation.fail(tenantId, 'order');
    expect(f.db.withSystemJobContext).toHaveBeenCalledWith(
      'order_allocation',
      'inventory.update',
      expect.any(Function),
      { tenantId, jobId: 'order' },
    );
  });
});

describe('picking use-case authorization, evidence and idempotency', () => {
  it('denies a missing warehouse before any database work', async () => {
    const f = fixture();
    await expect(
      f.picking.list({
        actorScope: 'PLATFORM',
        platformUserId: actor,
        action: 'execution.read',
      }),
    ).rejects.toMatchObject({ code: 'PICK.FORBIDDEN' });
    expect(f.db.withOrcaContext).not.toHaveBeenCalled();
  });
  it('denies revoked live assignments', async () => {
    const f = fixture();
    f.raw.mockResolvedValue([{ manager: true, staff: true, warehouse: false }]);
    await expect(
      f.picking.list(context('execution.read')),
    ).rejects.toMatchObject({ code: 'PICK.FORBIDDEN' });
  });
  it('restricts Staff lists to the assigned actor and paginates', async () => {
    const f = fixture();
    f.raw.mockResolvedValue([{ manager: false, staff: true, warehouse: true }]);
    f.pickWave.findMany.mockResolvedValue(
      Array.from({ length: 51 }, (_, id) => ({ id: String(id) })),
    );
    const result = await f.picking.list(context('execution.read'), 'cursor');
    expect(result.items).toHaveLength(50);
    expect(result.nextCursor).toBe('49');
    expect(f.pickWave.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ assignedToPlatformUserId: actor }),
      }),
    );
  });
  it('adds the persisted wave display code only to opted-in list and detail responses', async () => {
    const f = fixture();
    const read = context('execution.read');
    const row = {
      id: 'wave',
      waveCode: 'PICK-00000000-0000-4000-8000-000000000001',
      displayCode: 'PICK-HN-BD-20261130-003',
      status: 'ASSIGNED',
      assignedToPlatformUserId: actor,
    };
    f.pickWave.findMany.mockResolvedValue([
      row,
      { ...row, id: 'old', displayCode: null },
    ]);
    f.pickWave.findFirst.mockResolvedValue(row);

    const { items } = await f.picking.list(read, undefined, true);
    expect(items[0]).toMatchObject({
      waveCode: row.waveCode,
      displayCode: row.displayCode,
    });
    expect(items[1]).not.toHaveProperty('displayCode');
    expect((await f.picking.list(read)).items[0]).not.toHaveProperty(
      'displayCode',
    );
    expect(
      await f.picking.lines(row.id, read, undefined, false, true),
    ).toMatchObject({
      waveCode: row.waveCode,
      displayCode: row.displayCode,
    });
    expect(await f.picking.lines(row.id, read)).not.toHaveProperty(
      'displayCode',
    );
  });
  it('previews an unassigned pick backlog as a bounded read-only page', async () => {
    const f = fixture();
    f.fulfillmentItemLot.findMany.mockResolvedValue([
      {
        id: 'line-ready',
        tenantId: 'tenant-1',
        allocatedQty: 3,
        pickedQty: 0,
        orcaFulfillmentItem: {
          fulfillmentOrder: {
            sequenceNo: 1,
            parentOrderId: 'order-ready',
          },
        },
        orcaBin: { code: 'A-01' },
        orcaProduct: { sku: 'SKU-1', name: 'Coffee' },
        orcaLot: { lotCode: 'LOT-1' },
        orcaInventoryReservationFulfillmentItemLotId: [
          {
            id: 'reservation-ready',
            status: 'ACTIVE',
            qty: 3,
            consumedQty: 0,
            assignedAt: null,
            expiresAt: new Date('2099-01-01T00:00:00.000Z'),
          },
        ],
      },
      {
        id: 'line-hold',
        tenantId: 'tenant-1',
        allocatedQty: 2,
        pickedQty: 0,
        orcaFulfillmentItem: {
          fulfillmentOrder: {
            sequenceNo: 2,
            parentOrderId: 'order-hold',
          },
        },
        orcaBin: { code: 'B-01' },
        orcaProduct: { sku: 'SKU-2', name: 'Tea' },
        orcaLot: { lotCode: 'LOT-2' },
        orcaInventoryReservationFulfillmentItemLotId: [],
      },
    ]);
    f.raw
      .mockResolvedValueOnce([{ manager: true, staff: true, warehouse: true }])
      .mockResolvedValueOnce([
        { parentOrderId: 'order-ready', externalOrderCode: 'ORDER-READY' },
        { parentOrderId: 'order-hold', externalOrderCode: 'ORDER-HOLD' },
      ]);
    const result = await f.picking.backlog(context('execution.read'));
    expect(result).toMatchObject({
      lines: [
        {
          id: 'line-ready',
          orderCode: 'ORDER-READY',
          parcelNo: 1,
          remainingQty: 3,
          eligibility: 'READY',
        },
        {
          id: 'line-hold',
          orderCode: 'ORDER-HOLD',
          parcelNo: 2,
          remainingQty: 2,
          eligibility: 'RESERVATION_REQUIRED',
        },
      ],
      nextCursor: null,
      pageTotals: { lines: 2, readyLines: 1, blockedLines: 1 },
    });
    expect(f.fulfillmentItemLot.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          warehouseId,
          pickWaveId: null,
          orcaFulfillmentItem: {
            fulfillmentOrder: {
              status: 'STOCK_RESERVED',
            },
          },
        }),
        take: 101,
      }),
    );
    expect(f.inventory.reserveFefo).not.toHaveBeenCalled();
    expect(f.pickWave.create).not.toHaveBeenCalled();
  });
  it('hides historical pick lines whose expired reservations were renewed', async () => {
    const f = fixture();
    f.fulfillmentItemLot.findMany.mockResolvedValue([
      {
        id: 'line-superseded',
        tenantId: 'tenant-1',
        allocatedQty: 1,
        pickedQty: 0,
        orcaFulfillmentItem: {
          fulfillmentOrder: { sequenceNo: 1, parentOrderId: 'order-1' },
        },
        orcaBin: { code: 'A-01' },
        orcaProduct: { sku: 'SKU-1', name: 'Coffee' },
        orcaLot: { lotCode: 'LOT-1' },
        orcaInventoryReservationFulfillmentItemLotId: [
          {
            id: 'expired-renewed',
            status: 'EXPIRED',
            qty: 1,
            consumedQty: 0,
            assignedAt: null,
            expiresAt: new Date('2000-01-01T00:00:00.000Z'),
          },
        ],
      },
      {
        id: 'line-current',
        tenantId: 'tenant-1',
        allocatedQty: 1,
        pickedQty: 0,
        orcaFulfillmentItem: {
          fulfillmentOrder: { sequenceNo: 1, parentOrderId: 'order-1' },
        },
        orcaBin: { code: 'A-02' },
        orcaProduct: { sku: 'SKU-1', name: 'Coffee' },
        orcaLot: { lotCode: 'LOT-1' },
        orcaInventoryReservationFulfillmentItemLotId: [
          {
            id: 'active-current',
            status: 'ACTIVE',
            qty: 1,
            consumedQty: 0,
            assignedAt: null,
            expiresAt: new Date('2099-01-01T00:00:00.000Z'),
          },
        ],
      },
    ]);
    f.inventoryReservation.findMany.mockResolvedValue([
      {
        operationKey: 'renew:expired-renewed:stock-1',
        fulfillmentItemLotId: 'line-current',
      },
    ]);
    f.raw
      .mockResolvedValueOnce([{ manager: true, staff: true, warehouse: true }])
      .mockResolvedValueOnce([
        { parentOrderId: 'order-1', externalOrderCode: 'ORDER-1' },
      ]);

    const result = await f.picking.backlog(context('execution.read'));

    expect(result.lines).toEqual([
      expect.objectContaining({ id: 'line-current', eligibility: 'READY' }),
    ]);
    expect(f.inventoryReservation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          warehouseId,
          OR: [
            {
              operationKey: { startsWith: 'renew:expired-renewed:' },
            },
          ],
        }),
      }),
    );
  });
  it('previews wave parcel and line capacity without assigning stock', async () => {
    const f = fixture();
    f.fulfillmentOrder.findMany.mockResolvedValue([]);
    const result = await f.picking.previewWave(
      { cutoffAt: new Date().toISOString(), maxParcels: 20 },
      context('execution.read'),
    );
    expect(result).toEqual({
      parcelLimit: 20,
      proposedParcels: 0,
      proposedOrders: 0,
      proposedLines: 0,
      firstParcelTooLarge: false,
      candidateScanLimitReached: false,
    });
    expect(f.fulfillmentOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          warehouseId,
          status: 'STOCK_RESERVED',
        }),
        take: 1000,
      }),
    );
    expect(f.inventory.reserveFefo).not.toHaveBeenCalled();
    expect(f.pickWave.create).not.toHaveBeenCalled();
  });
  it('previews eligible parcels in cutoff then creation/id order within the line ceiling', async () => {
    const f = fixture();
    f.raw
      .mockResolvedValueOnce([
        {
          allowed: true,
          eligible: true,
          manager: true,
          staff: true,
          warehouse: true,
        },
      ])
      .mockResolvedValueOnce([{ id: 'parcel', allowed: true }]);
    f.fulfillmentOrder.findMany.mockResolvedValue([
      {
        id: 'parcel',
        parentOrderId: 'parent',
        items: [{ id: 'item', qty: 2 }],
        inventoryReservations: [
          {
            id: 'reservation',
            qty: 2,
            expiresAt: new Date(Date.now() + 60000),
            fulfillmentItemLotId: 'line',
            orcaFulfillmentItemLot: { fulfillmentItemId: 'item' },
          },
        ],
      },
    ]);
    const result = await f.picking.previewWave(
      { cutoffAt: new Date(Date.now() - 1000).toISOString(), maxParcels: 10 },
      context('execution.read'),
    );
    expect(result).toMatchObject({
      parcelLimit: 10,
      proposedParcels: 1,
      proposedOrders: 1,
      proposedLines: 1,
    });
    expect(f.fulfillmentOrder.create).not.toHaveBeenCalled();
    expect(f.inventory.reserveFefo).not.toHaveBeenCalled();
  });
  it('previews ready parcels beyond a full page of unapproved Seller orders', async () => {
    const f = fixture();
    const createdAt = new Date(Date.now() - 2_000);
    const waiting = Array.from({ length: 1000 }, (_, i) => ({
      id: `waiting-${i}`,
      parentOrderId: `order-${i}`,
      createdAt,
    }));
    f.fulfillmentOrder.findMany
      .mockResolvedValueOnce(waiting)
      .mockResolvedValueOnce([
        {
          id: 'parcel-ready',
          parentOrderId: 'order-ready',
          createdAt: new Date(Date.now() - 1_000),
          items: [{ id: 'item', qty: 1 }],
          inventoryReservations: [
            {
              id: 'hold',
              qty: 1,
              expiresAt: new Date(Date.now() + 60_000),
              fulfillmentItemLotId: 'line',
              orcaFulfillmentItemLot: { fulfillmentItemId: 'item' },
            },
          ],
        },
      ]);
    f.raw
      .mockResolvedValueOnce([{ manager: true, staff: true, warehouse: true }])
      .mockResolvedValueOnce(waiting.map(({ id }) => ({ id, allowed: false })))
      .mockResolvedValueOnce([{ id: 'parcel-ready', allowed: true }]);

    await expect(
      f.picking.previewWave(
        { cutoffAt: new Date().toISOString(), maxParcels: 1 },
        context('execution.read'),
      ),
    ).resolves.toMatchObject({ proposedParcels: 1, proposedOrders: 1 });
    expect(f.fulfillmentOrder.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { createdAt, id: { gt: 'waiting-999' } },
          ]),
        }),
      }),
    );
  });

  it('returns only operational pick fields and matching open shortage evidence', async () => {
    const f = fixture();
    f.fulfillmentItemLot.findMany.mockResolvedValue([line]);
    f.operationalException.findMany.mockResolvedValue([
      { id: 'short', aggregateId: 'line', evidenceRefs: { reason: 'missing' } },
    ]);
    const result = await f.picking.lines('wave', context('execution.read'));
    expect(result.lines[0]).toMatchObject({
      sku: 'SKU',
      remainingQty: 2,
      pickedQty: 0,
      shortage: { id: 'short' },
    });
    expect(result.lines[0]).not.toHaveProperty('tenantId');
    expect(result.lines[0]).not.toHaveProperty('codAmount');
    expect(result.lines[0]).not.toHaveProperty('bookingFailed');
    expect(f.db.withOrcaContext).toHaveBeenCalledTimes(1);
  });
  describe('PickingService.lines booking failure enrichment', () => {
    const makePickRow = (
      id: string,
      fulfillmentOrderId: string,
      rowTenantId = tenantId,
      parcelNo = 1,
    ) => ({
      ...line,
      id,
      tenantId: rowTenantId,
      pickedQty: 100,
      orcaInventoryReservationFulfillmentItemLotId: [
        { qty: 100, consumedQty: 100 },
      ],
      orcaFulfillmentItem: {
        id: `item-${id}`,
        fulfillmentOrderId,
        fulfillmentOrder: {
          id: fulfillmentOrderId,
          status: 'PICKED',
          parentOrderId: 'order',
          sequenceNo: parcelNo,
          parentOrder: { externalOrderCode: `ORD-${parcelNo}` },
        },
      },
    });

    it('batches packing.read lookup, flags only PACKED_AWAITING_LABEL with latest FAILED and no active outbound shipment, and strips sensitive fields', async () => {
      const f = fixture();
      const t2 = '00000000-0000-4000-8000-000000000099';
      f.fulfillmentItemLot.findMany.mockResolvedValue([
        makePickRow('l1', 'parcel-failed', tenantId, 2),
        makePickRow('l2', 'parcel-failed', tenantId, 2),
        makePickRow('l3', 'parcel-retrying', tenantId, 3),
        makePickRow('l4', 'parcel-cancelled', tenantId, 4),
        makePickRow('l5', 'parcel-zero-shipments', t2, 5),
      ]);
      f.fulfillmentOrder.findMany.mockResolvedValue([
        { id: 'parcel-failed', tenantId },
        { id: 'parcel-retrying', tenantId },
        { id: 'parcel-cancelled', tenantId },
        { id: 'parcel-zero-shipments', tenantId: t2 },
      ]);
      f.shipment.findMany.mockResolvedValue([
        {
          id: 'ship-failed-latest',
          tenantId,
          fulfillmentOrderId: 'parcel-failed',
          bookingState: 'FAILED',
          active: false,
          createdAt: new Date('2026-12-06T07:00:00Z'),
          updatedAt: new Date('2026-12-06T07:05:00Z'),
        },
        {
          id: 'ship-retrying-active',
          tenantId,
          fulfillmentOrderId: 'parcel-retrying',
          bookingState: 'INTENT',
          active: true,
          createdAt: new Date('2026-12-06T07:10:00Z'),
          updatedAt: new Date('2026-12-06T07:10:00Z'),
        },
        {
          id: 'ship-retrying-old-failed',
          tenantId,
          fulfillmentOrderId: 'parcel-retrying',
          bookingState: 'FAILED',
          active: false,
          createdAt: new Date('2026-12-06T07:00:00Z'),
          updatedAt: new Date('2026-12-06T07:00:00Z'),
        },
        {
          id: 'ship-cancelled-latest',
          tenantId,
          fulfillmentOrderId: 'parcel-cancelled',
          bookingState: 'CANCELLED',
          active: false,
          createdAt: new Date('2026-12-06T07:10:00Z'),
          updatedAt: new Date('2026-12-06T07:10:00Z'),
        },
        {
          id: 'ship-cancelled-old-failed',
          tenantId,
          fulfillmentOrderId: 'parcel-cancelled',
          bookingState: 'FAILED',
          active: false,
          createdAt: new Date('2026-12-06T07:00:00Z'),
          updatedAt: new Date('2026-12-06T07:00:00Z'),
        },
      ]);

      const result = await f.picking.lines(
        'wave',
        context('execution.read'),
        undefined,
        false,
        false,
        undefined,
        true,
      );

      expect(f.db.withOrcaContext).toHaveBeenCalledTimes(2);
      expect(f.db.withOrcaContext).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          actorScope: 'PLATFORM',
          platformUserId: actor,
          warehouseId,
          action: 'packing.read',
        }),
        expect.any(Function),
      );
      expect(f.fulfillmentOrder.findMany).toHaveBeenCalledTimes(1);
      expect(f.fulfillmentOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            warehouseId,
            status: 'PACKED_AWAITING_LABEL',
          }),
        }),
      );
      expect(f.shipment.findMany).toHaveBeenCalledTimes(1);
      expect(f.shipment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            warehouseId,
            direction: 'OUTBOUND',
          }),
          orderBy: [
            { createdAt: 'desc' },
            { updatedAt: 'desc' },
            { id: 'desc' },
          ],
        }),
      );

      expect(result.lines[0]).toMatchObject({
        id: 'l1',
        fulfillmentOrderId: 'parcel-failed',
        bookingFailed: true,
      });
      expect(result.lines[1]).toMatchObject({
        id: 'l2',
        fulfillmentOrderId: 'parcel-failed',
        bookingFailed: true,
      });
      for (const nonFailed of result.lines.slice(2)) {
        expect(nonFailed).not.toHaveProperty('bookingFailed');
      }
      for (const item of result.lines) {
        expect(item).not.toHaveProperty('tenantId');
        expect(item).not.toHaveProperty('failureCode');
        expect(item).not.toHaveProperty('codAmount');
        expect(item).not.toHaveProperty('recipientName');
      }
    });

    it('skips packing.read transaction when page is empty or no parcels are PACKED_AWAITING_LABEL', async () => {
      const f = fixture();
      f.fulfillmentItemLot.findMany.mockResolvedValue([]);

      const empty = await f.picking.lines(
        'wave',
        context('execution.read'),
        undefined,
        false,
        false,
        undefined,
        true,
      );
      expect(empty.lines).toEqual([]);
      expect(f.db.withOrcaContext).toHaveBeenCalledTimes(1);

      f.fulfillmentItemLot.findMany.mockResolvedValue([
        makePickRow('l1', 'parcel-packed'),
      ]);
      f.fulfillmentOrder.findMany.mockResolvedValue([]);
      const noAwaiting = await f.picking.lines(
        'wave',
        context('execution.read'),
        undefined,
        false,
        false,
        undefined,
        true,
      );
      expect(noAwaiting.lines[0]).not.toHaveProperty('bookingFailed');
      expect(f.shipment.findMany).not.toHaveBeenCalled();
    });

    it('fails closed if wave assignment is revoked before packing.read re-verification', async () => {
      const f = fixture();
      f.fulfillmentItemLot.findMany.mockResolvedValue([
        makePickRow('l1', 'parcel-failed'),
      ]);
      f.pickWave.findFirst
        .mockResolvedValueOnce({
          id: 'wave',
          waveCode: 'PICK',
          assignedToPlatformUserId: actor,
          status: 'COMPLETED',
        })
        .mockResolvedValueOnce(null);

      await expect(
        f.picking.lines(
          'wave',
          context('execution.read'),
          undefined,
          false,
          false,
          undefined,
          true,
        ),
      ).rejects.toMatchObject({ code: 'PICK.NOT_FOUND' });
      expect(f.shipment.findMany).not.toHaveBeenCalled();
    });
  });
  it('rejects absent waves and pages replacement history beyond 500 lines', async () => {
    const f = fixture();
    f.pickWave.findFirst.mockResolvedValue(null);
    await expect(
      f.picking.lines('wave', context('execution.read')),
    ).rejects.toMatchObject({ code: 'PICK.NOT_FOUND' });
    f.pickWave.findFirst.mockResolvedValue({ id: 'wave' });
    f.fulfillmentItemLot.findMany.mockResolvedValue(Array(501).fill(line));
    const first = await f.picking.lines('wave', context('execution.read'));
    expect(first.lines).toHaveLength(500);
    expect(first.nextCursor).toBe('line');
    if (!first.nextCursor) throw new Error('Missing cursor');
    f.fulfillmentItemLot.findMany.mockResolvedValue([line]);
    const second = await f.picking.lines(
      'wave',
      context('execution.read'),
      first.nextCursor,
    );
    expect(second.lines).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(f.fulfillmentItemLot.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { orcaBin: { code: { gt: 'BIN' } } },
            { orcaBin: { code: 'BIN' }, id: { gt: 'line' } },
          ],
        }),
      }),
    );
    f.fulfillmentItemLot.findFirst.mockResolvedValue(null);
    await expect(
      f.picking.lines('wave', context('execution.read'), 'foreign'),
    ).rejects.toMatchObject({ code: 'PICK.NOT_FOUND' });
  });
  it('rejects a newly held parent before any confirmation or consumption', async () => {
    const f = fixture();
    f.raw.mockResolvedValue([
      { allowed: false, manager: true, staff: true, warehouse: true },
    ]);
    await expect(
      f.picking.confirm('line', scan, context('inventory.update')),
    ).rejects.toMatchObject({ code: 'PICK.ORDER_BLOCKED' });
    expect(f.pickConfirmation.create).not.toHaveBeenCalled();
    expect(f.inventory.consume).not.toHaveBeenCalled();
  });
  describe('PickingService.confirm without a lot scan', () => {
    const noLot = { ...scan, lotScan: undefined };

    afterEach(() => jest.restoreAllMocks());

    it('requires a lot scan by default even for a single lot without expiry', async () => {
      const environment = { ...process.env };
      delete environment.ORCA_PICK_REQUIRE_LOT_SCAN;
      jest.replaceProperty(process, 'env', environment);
      const f = fixture();

      await expect(
        f.picking.confirm('line', noLot, context('inventory.update')),
      ).rejects.toMatchObject({ code: 'PICK.LOT_SCAN_REQUIRED' });
      expect(f.inventoryStock.groupBy).not.toHaveBeenCalled();
      expect(f.inventory.consume).not.toHaveBeenCalled();
    });

    beforeEach(() => {
      jest.replaceProperty(process, 'env', {
        ...process.env,
        ORCA_PICK_REQUIRE_LOT_SCAN: 'false',
      });
    });

    it('confirms single-lot untracked stock when the rollback flag is enabled', async () => {
      const f = fixture();

      await f.picking.confirm('line', noLot, context('inventory.update'));

      expect(f.inventoryStock.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            productId: 'product',
            onHandQty: { gt: 0 },
          }),
        }),
      );
      expect(f.inventory.consume).toHaveBeenCalledTimes(1);
    });

    it('rejects with PICK.LOT_SCAN_REQUIRED when the bin holds several lots', async () => {
      const f = fixture();
      f.inventoryStock.groupBy.mockResolvedValue([
        { lotId: 'lot-1' },
        { lotId: 'lot-2' },
      ]);

      await expect(
        f.picking.confirm('line', noLot, context('inventory.update')),
      ).rejects.toMatchObject({ code: 'PICK.LOT_SCAN_REQUIRED' });
      expect(f.inventory.consume).not.toHaveBeenCalled();
    });

    it('rejects with PICK.LOT_SCAN_REQUIRED for an expiry-tracked SKU without querying stock', async () => {
      const f = fixture();
      f.fulfillmentItemLot.findFirst.mockResolvedValue({
        ...line,
        orcaProduct: { ...line.orcaProduct, trackExpiry: true },
      });

      await expect(
        f.picking.confirm('line', noLot, context('inventory.update')),
      ).rejects.toMatchObject({ code: 'PICK.LOT_SCAN_REQUIRED' });
      expect(f.inventoryStock.groupBy).not.toHaveBeenCalled();
      expect(f.pickConfirmation.create).not.toHaveBeenCalled();
    });
  });
  it.each([1, 0])(
    'returns whole-parcel status with %i assigned holds left after a scan',
    async (remaining) => {
      const f = fixture();
      f.inventoryReservation.count.mockResolvedValue(remaining);

      const result = await f.picking.confirm(
        'line',
        { ...scan, qty: 2 },
        context('inventory.update'),
      );

      expect(result).toMatchObject({
        fulfillmentOrderId: 'parcel',
        fulfillmentStatus: remaining ? 'PICKING' : 'PICKED',
        remainingQty: 0,
      });
      expect(f.inventoryReservation.count).toHaveBeenCalledWith({
        where: {
          tenantId,
          fulfillmentOrderId: 'parcel',
          status: 'PICK_ASSIGNED',
        },
      });
    },
  );
  it('replays an identical committed scan without consuming again', async () => {
    const f = fixture();
    await f.picking.confirm('line', scan, context('inventory.update'));
    const saved = f.pickOperation.create.mock.calls[0]?.[0].data;
    f.pickOperation.findUnique.mockResolvedValue(saved);
    const replay = await f.picking.confirm(
      'line',
      scan,
      context('inventory.update'),
    );
    expect(replay).toMatchObject({
      pickedQty: 1,
      remainingQty: 1,
      confirmationId: 'proof',
      fulfillmentOrderId: 'parcel',
      fulfillmentStatus: 'PICKED',
    });
    expect(f.inventory.consume).toHaveBeenCalledTimes(1);
  });
  it('rejects reused scan keys with changed intent', async () => {
    const f = fixture();
    f.pickOperation.findUnique.mockResolvedValue({
      actorId: actor,
      kind: 'SHORT',
      requestHash: 'different',
      result: {},
    });
    await expect(
      f.picking.confirm('line', scan, context('inventory.update')),
    ).rejects.toMatchObject({ code: 'PICK.IDEMPOTENCY_CONFLICT' });
    expect(f.inventory.consume).not.toHaveBeenCalled();
  });
  it.each([
    { expectedVersion: 2, code: 'PICK.STALE_VERSION' },
    { binScan: 'wrong', code: 'PICK.WRONG_BIN' },
    { qty: 3, code: 'PICK.OVER_PICK' },
  ])(
    'rejects an invalid scan without inventory effects: %j',
    async ({ code, ...patch }) => {
      const f = fixture();
      await expect(
        f.picking.confirm(
          'line',
          { ...scan, ...patch },
          context('inventory.update'),
        ),
      ).rejects.toMatchObject({ code });
      expect(f.inventory.consume).not.toHaveBeenCalled();
    },
  );
  it('passes trimmed lotScan to native barcode disambiguation for shared bins and confirms when distinct', async () => {
    const f = fixture();
    f.fulfillmentItemLot.findFirst.mockResolvedValue({
      ...line,
      lotId: 'lot-uuid-1',
      orcaBin: { code: 'HCM-STORAGE-1', barcode: 'BIN-QR-1' },
      orcaProduct: {
        sku: 'DCT-8677751',
        name: 'Trail Shorts',
        barcode: '8930008677751',
        trackExpiry: false,
      },
      orcaLot: { lotCode: 'RCV-317f0b23-b0f7-4b4f-9dc0-51be35646f1e-L1' },
    });

    const result = await f.picking.confirm(
      'line',
      {
        ...scan,
        binScan: 'HCM-STORAGE-1',
        skuScan: 'DCT-8677751',
        lotScan: ' RCV-317f0b23-b0f7-4b4f-9dc0-51be35646f1e-L1 ',
      },
      context('inventory.update'),
    );

    expect(result).toMatchObject({ pickedQty: 1, remainingQty: 1 });
    expect(f.raw).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.stringContaining('orca_pick_native_barcode_allowed'),
      ]),
      'line',
      'DCT-8677751',
      'RCV-317f0b23-b0f7-4b4f-9dc0-51be35646f1e-L1',
    );
    expect(f.inventory.consume).toHaveBeenCalledTimes(1);
  });
  it('rejects with PICK.WRONG_SKU when native SKU/lot remains ambiguous in a shared bin', async () => {
    const f = fixture();
    f.raw.mockImplementation(async (strings: TemplateStringsArray) =>
      String(strings).includes('orca_pick_native_barcode_allowed')
        ? [{ allowed: false }]
        : [
            {
              allowed: true,
              eligible: true,
              manager: false,
              staff: true,
              warehouse: true,
              parentOrderId: 'order',
              externalOrderCode: 'ORDER-1',
            },
          ],
    );

    await expect(
      f.picking.confirm('line', scan, context('inventory.update')),
    ).rejects.toMatchObject({ code: 'PICK.WRONG_SKU' });
    expect(f.pickConfirmation.create).not.toHaveBeenCalled();
    expect(f.inventory.consume).not.toHaveBeenCalled();
  });
  it('accepts scoped ORCA SKU and lot QR codes without querying native barcode ambiguity', async () => {
    const f = fixture();
    f.fulfillmentItemLot.findFirst.mockResolvedValue({
      ...line,
      lotId: 'lot-uuid-1',
    });

    await expect(
      f.picking.confirm(
        'line',
        {
          ...scan,
          skuScan: 'ORCA:SKU:product',
          lotScan: ' ORCA:LOT:lot-uuid-1 ',
        },
        context('inventory.update'),
      ),
    ).resolves.toMatchObject({ pickedQty: 1, remainingQty: 1 });

    expect(
      f.raw.mock.calls.some(([strings]) =>
        String(strings).includes('orca_pick_native_barcode_allowed'),
      ),
    ).toBe(false);
    expect(f.inventory.consume).toHaveBeenCalledTimes(1);
  });
  it('blocks scanning an open shortage', async () => {
    const f = fixture();
    f.operationalException.count.mockResolvedValue(1);
    await expect(
      f.picking.confirm('line', scan, context('inventory.update')),
    ).rejects.toMatchObject({ code: 'PICK.PICK_SHORT' });
    expect(f.pickConfirmation.create).not.toHaveBeenCalled();
  });
  it('rejects lines assigned to another picker', async () => {
    const f = fixture();
    f.fulfillmentItemLot.findFirst.mockResolvedValue({
      ...line,
      orcaPickWave: { assignedToPlatformUserId: 'other' },
    });
    await expect(
      f.picking.confirm('line', scan, context('inventory.update')),
    ).rejects.toMatchObject({ code: 'PICK.NOT_ASSIGNED' });
  });
  it('records a partial short pick and requests a blind count without consuming stock', async () => {
    const f = fixture();
    const result = await f.picking.short(
      'line',
      {
        clientScanId: tenantId,
        expectedVersion: 1,
        observedQty: 0,
        reason: 'Missing goods',
        evidenceKey: newPickEvidence(
          { tenantId, warehouseId, lineId: 'line', actorId: actor },
          {
            contentType: 'image/png',
            fileSizeBytes: 68,
            sha256: 'a'.repeat(64),
          },
        ).objectKey,
      },
      context('inventory.update'),
    );
    expect(result).toMatchObject({
      status: 'PICK_SHORT',
      pickedQty: 0,
      version: 2,
    });
    expect(f.shortInventory.request).toHaveBeenCalled();
    expect(f.inventory.consume).not.toHaveBeenCalled();
    expect(f.pickWave.update).toHaveBeenCalledWith({
      where: { id: 'wave' },
      data: expect.objectContaining({ status: 'EXCEPTION' }),
    });
  });
  it('rejects fabricated or missing uploaded evidence before any shortage effects', async () => {
    const input = {
      clientScanId: tenantId,
      expectedVersion: 1,
      observedQty: 0,
      reason: 'Missing',
      evidenceKey: '1',
    };
    const forged = fixture();
    await expect(
      forged.picking.short('line', input, context('inventory.update')),
    ).rejects.toMatchObject({ code: 'PICK.INVALID_EVIDENCE' });
    expect(forged.evidenceStorage.verify).not.toHaveBeenCalled();
    expect(forged.shortInventory.request).not.toHaveBeenCalled();
    expect(forged.operationalException.create).not.toHaveBeenCalled();
    const missing = fixture();
    missing.evidenceStorage.verify.mockRejectedValue(
      new Error('Object missing'),
    );
    input.evidenceKey = newPickEvidence(
      { tenantId, warehouseId, lineId: 'line', actorId: actor },
      { contentType: 'image/png', fileSizeBytes: 68, sha256: 'a'.repeat(64) },
    ).objectKey;
    await expect(
      missing.picking.short('line', input, context('inventory.update')),
    ).rejects.toThrow('Object missing');
    expect(missing.shortInventory.request).not.toHaveBeenCalled();
    expect(missing.operationalException.create).not.toHaveBeenCalled();
    expect(missing.pickOperation.create).not.toHaveBeenCalled();
    expect(missing.inventory.consume).not.toHaveBeenCalled();
  });
  it('only signs download links for evidence attached to the scoped shortage', async () => {
    const f = fixture();
    const key = newPickEvidence(
      { tenantId, warehouseId, lineId: 'line', actorId: actor },
      { contentType: 'image/png', fileSizeBytes: 68, sha256: 'a'.repeat(64) },
    ).objectKey;
    await expect(
      f.picking.downloadEvidence('line', key, context('execution.read')),
    ).rejects.toMatchObject({ code: 'PICK.INVALID_EVIDENCE' });
    expect(f.evidenceStorage.signDownload).not.toHaveBeenCalled();
    f.operationalException.findMany.mockResolvedValue([
      { evidenceRefs: { evidenceKey: key } },
    ]);
    await f.picking.downloadEvidence('line', key, context('execution.read'));
    expect(f.evidenceStorage.signDownload).toHaveBeenCalledWith(key);
  });
  it('rejects a shortage that does not describe a shortage', async () => {
    const f = fixture();
    await expect(
      f.picking.short(
        'line',
        {
          clientScanId: tenantId,
          expectedVersion: 1,
          observedQty: 2,
          reason: 'Missing',
          evidenceKey: newPickEvidence(
            { tenantId, warehouseId, lineId: 'line', actorId: actor },
            {
              contentType: 'image/png',
              fileSizeBytes: 68,
              sha256: 'a'.repeat(64),
            },
          ).objectKey,
        },
        context('inventory.update'),
      ),
    ).rejects.toMatchObject({ code: 'PICK.INVALID_SHORTAGE' });
    expect(f.shortInventory.request).not.toHaveBeenCalled();
  });
  it('requires Manager authority and an open shortage for replacement', async () => {
    const f = fixture();
    await expect(
      f.picking.replace(
        'short',
        { clientScanId: tenantId, reason: 'approve' },
        context('execution.update'),
      ),
    ).rejects.toMatchObject({ code: 'PICK.NOT_FOUND' });
    expect(f.inventory.reserveFefo).not.toHaveBeenCalled();
  });
  it('replaces only unpicked quantity and audits the approving actor', async () => {
    const f = fixture();
    f.operationalException.findFirst.mockResolvedValue({
      id: 'short',
      aggregateId: 'line',
      evidenceRefs: { observedQty: 0 },
    });
    const result = await f.picking.replace(
      'short',
      { clientScanId: tenantId, reason: 'verified alternate lot' },
      context('execution.update'),
    );
    expect(result).toMatchObject({
      status: 'RESOLVED',
      replacementLineIds: ['new-line'],
    });
    expect(f.inventory.reserveFefo).toHaveBeenCalledWith(
      expect.objectContaining({
        qty: 2,
        replacementReservationId: 'hold',
        substitutionApprovalRef: 'short',
      }),
      expect.objectContaining({ action: 'inventory.update' }),
      expect.anything(),
    );
    expect(f.operationalException.update).toHaveBeenCalledWith({
      where: { id: 'short' },
      data: expect.objectContaining({
        evidenceRefs: expect.objectContaining({
          approvedBy: actor,
          isSelfApproved: false,
        }),
      }),
    });
  });
  it('lets one operator approve their own shortage and records the self-approval', async () => {
    const f = fixture();
    f.operationalException.findFirst.mockResolvedValue({
      id: 'short',
      aggregateId: 'line',
      evidenceRefs: { observedQty: 0, actorId: actor },
    });

    await f.picking.replace(
      'short',
      { clientScanId: tenantId, reason: 'own shortage, alternate lot' },
      context('execution.update'),
    );

    expect(f.operationalException.update).toHaveBeenCalledWith({
      where: { id: 'short' },
      data: expect.objectContaining({
        status: 'RESOLVED',
        evidenceRefs: expect.objectContaining({
          approvedBy: actor,
          isSelfApproved: true,
        }),
      }),
    });
  });
  it('rejects a future cutoff and empty eligible set', async () => {
    const f = fixture();
    await expect(
      f.picking.createWave(
        { ...input, cutoffAt: '2026-10-21T03:00:00Z' },
        context('execution.create'),
      ),
    ).rejects.toMatchObject({ code: 'PICK.INVALID_CUTOFF' });
    await expect(
      f.picking.createWave(input, context('execution.create')),
    ).rejects.toMatchObject({ code: 'PICK.NO_ELIGIBLE_LINES' });
    expect(f.pickWave.create).not.toHaveBeenCalled();
  });
  it('continues past incomplete parcels and freezes assigned holds without TTL', async () => {
    const f = fixture();
    f.fulfillmentOrder.findMany
      .mockResolvedValueOnce([
        {
          id: 'incomplete',
          tenantId,
          createdAt: new Date('2026-10-20T01:00:00Z'),
        },
      ])
      .mockResolvedValueOnce([
        { id: 'parcel', tenantId, createdAt: new Date('2026-10-20T01:30:00Z') },
      ])
      .mockResolvedValue([]);
    f.inventoryReservation.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 'hold',
          qty: 2,
          status: 'ACTIVE',
          expiresAt: new Date('2026-10-20T03:30:00Z'),
          fulfillmentItemLotId: 'line',
          orcaFulfillmentItemLot: { fulfillmentItemId: 'item' },
        },
      ]);
    const result = await f.picking.createWave(
      input,
      context('execution.create'),
    );
    expect(result).toMatchObject({ waveId: 'wave' });
    expect(f.fulfillmentOrder.findMany).toHaveBeenCalledTimes(3);
    expect(f.inventoryReservation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'PICK_ASSIGNED',
          expiresAt: null,
        }),
      }),
    );
  });
});

describe('durable wave request outcomes', () => {
  it('signals the wave relay only after the request is committed', async () => {
    const publishWakeup = jest.fn().mockResolvedValue(undefined);
    const f = fixture({ publishWakeup } as unknown as RealtimeEventBusPort);
    const row = {
      requestId: tenantId,
      status: 'PROCESSING',
      waveId: null,
      errorCode: null,
    };
    let finishCommit: () => void = () => {
      throw new Error('Request has not started');
    };
    f.db.withOrcaContext.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCommit = () => resolve(row);
        }),
    );
    const request = f.requests.request(input, context('execution.create'));
    expect(publishWakeup).not.toHaveBeenCalled();
    finishCommit();
    await expect(request).resolves.toEqual(row);
    expect(publishWakeup).toHaveBeenCalledWith('pick_wave');
  });

  it('leaves an accepted request available for polling when the wakeup fails', async () => {
    const publishWakeup = jest
      .fn()
      .mockRejectedValue(new Error('Redis unavailable'));
    const f = fixture({ publishWakeup } as unknown as RealtimeEventBusPort);
    f.raw.mockResolvedValue([
      {
        requestId: tenantId,
        status: 'PROCESSING',
        waveId: null,
        errorCode: null,
      },
    ]);

    await expect(
      f.requests.request(input, context('execution.create')),
    ).resolves.toMatchObject({
      status: 'PROCESSING',
    });
    expect(publishWakeup).toHaveBeenCalledWith('pick_wave');
  });

  it('requires Manager warehouse context before persisting a request', async () => {
    const f = fixture();
    await expect(
      f.requests.request(input, {
        actorScope: 'SYSTEM',
        systemJob: 'test',
        action: 'execution.create',
      }),
    ).rejects.toMatchObject({ code: 'PICK.FORBIDDEN' });
    expect(f.db.withOrcaContext).not.toHaveBeenCalled();
  });
  it('returns processing evidence and reads status through scoped helpers', async () => {
    const f = fixture();
    f.raw.mockResolvedValue([
      {
        requestId: tenantId,
        status: 'PROCESSING',
        waveId: null,
        errorCode: null,
      },
    ]);
    expect(
      await f.requests.request(input, context('execution.create')),
    ).toMatchObject({ status: 'PROCESSING' });
    expect(
      await f.requests.status(tenantId, context('execution.read')),
    ).toMatchObject({ requestId: tenantId });
  });
  it.each([
    ['22023', 'PICK.INVALID_CUTOFF'],
    ['23505', 'PICK.IDEMPOTENCY_CONFLICT'],
    ['42501', 'PICK.FORBIDDEN'],
  ])('maps SQL state %s without exposing SQL', async (code, expected) => {
    const f = fixture();
    f.raw.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('synthetic', {
        code: 'P2010',
        clientVersion: 'test',
        meta: { code },
      }),
    );
    await expect(
      f.requests.request(input, context('execution.create')),
    ).rejects.toMatchObject({ code: expected });
  });
  it('rejects an invisible request and missing status', async () => {
    const f = fixture();
    f.raw.mockResolvedValue([]);
    await expect(
      f.requests.request(input, context('execution.create')),
    ).rejects.toMatchObject({ code: 'PICK.FORBIDDEN' });
    await expect(
      f.requests.status(tenantId, context('execution.read')),
    ).rejects.toMatchObject({ code: 'PICK.NOT_FOUND' });
  });
  it('processes a committed request and records the resulting wave', async () => {
    const f = fixture();
    f.raw.mockResolvedValue([
      {
        id: tenantId,
        warehouseId,
        actorId: actor,
        assigneeId: actor,
        cutoffAt: new Date(input.cutoffAt),
      },
    ]);
    jest.spyOn(f.picking, 'createWave').mockResolvedValue({ waveId: 'wave' });
    await f.requests.process(tenantId);
    expect(f.picking.createWave).toHaveBeenCalledWith(
      { ...input, cutoffAt: new Date(input.cutoffAt).toISOString() },
      expect.objectContaining({ platformUserId: actor }),
      expect.anything(),
    );
    expect(
      f.execute.mock.calls.some(([sql]) =>
        String(sql).includes('orca_pick_wave_finish'),
      ),
    ).toBe(true);
  });
  it('leaves a revoked or already finished request without creating work', async () => {
    const f = fixture();
    f.raw.mockResolvedValue([]);
    const spy = jest.spyOn(f.picking, 'createWave');
    await f.requests.process(tenantId);
    expect(spy).not.toHaveBeenCalled();
  });
  it('persists terminal business failure and propagates it to the queue', async () => {
    const f = fixture();
    f.raw.mockResolvedValue([
      {
        id: tenantId,
        warehouseId,
        actorId: actor,
        assigneeId: actor,
        cutoffAt: new Date(input.cutoffAt),
      },
    ]);
    jest.spyOn(f.picking, 'createWave').mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'PICK.NO_ELIGIBLE_LINES',
        message: 'empty',
      }),
    );
    await expect(f.requests.process(tenantId)).rejects.toMatchObject({
      code: 'PICK.NO_ELIGIBLE_LINES',
    });
    expect(f.db.withSystemJobContext).toHaveBeenCalledTimes(2);
  });
  it('discovers pending requests and records exhausted queue failure in the exact request scope', async () => {
    const f = fixture();
    f.raw.mockResolvedValue([{ id: tenantId }]);
    expect(await f.requests.pending()).toEqual([{ id: tenantId }]);
    await f.requests.fail(tenantId);
    expect(f.db.withSystemJobContext).toHaveBeenLastCalledWith(
      'pick_wave',
      'execution.create',
      expect.any(Function),
      { jobId: tenantId },
    );
  });
});

describe('pick wave relay wakeups', () => {
  it('queues pending waves on wakeup and still discovers work when a signal is missed', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      NODE_ENV: 'development',
      JEST_WORKER_ID: '',
    });
    const f = fixture();
    const wakeups: Array<() => void> = [];
    const unsubscribe = jest.fn();
    const realtime = {
      subscribeWakeup: jest.fn((_topic: string, callback: () => void) => {
        wakeups.push(callback);
        return unsubscribe;
      }),
    };
    const waveQueue = {
      getJob: jest.fn().mockResolvedValue(undefined),
      add: jest.fn().mockResolvedValue(undefined),
    };
    const pending = jest.spyOn(f.requests, 'pending');
    pending
      .mockResolvedValueOnce([{ id: tenantId }])
      .mockResolvedValueOnce([{ id: warehouseId }]);
    f.raw.mockResolvedValue([]);
    const relay = new AllocationRelay(
      f.db as unknown as PrismaService,
      {} as Queue,
      waveQueue as unknown as Queue<{ requestId: string }>,
      f.requests,
      f.config,
      realtime as unknown as RealtimeEventBusPort,
    );
    relay.onApplicationBootstrap();

    try {
      expect(realtime.subscribeWakeup).toHaveBeenCalledWith(
        'pick_wave',
        expect.any(Function),
      );
      wakeups[0]?.();
      await jest.advanceTimersByTimeAsync(0);
      expect(waveQueue.add).toHaveBeenCalledWith(
        'create-wave',
        { requestId: tenantId },
        expect.objectContaining({ jobId: tenantId }),
      );
      expect(f.db.withSystemJobContext).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(5000);
      expect(waveQueue.add).toHaveBeenLastCalledWith(
        'create-wave',
        { requestId: warehouseId },
        expect.objectContaining({ jobId: warehouseId }),
      );
    } finally {
      await relay.onApplicationShutdown();
    }
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });
});
