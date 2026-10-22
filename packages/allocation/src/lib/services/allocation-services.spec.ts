import 'reflect-metadata';
import { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { InventoryFacade, AllocationStockReader } from '@orca/inventory';
import {
  AllocationCostPort,
  AllocationPolicyPort,
  ApplicationError,
} from '@orca/shared';

import { AllocationService } from './allocation.service';

const tenantId = '00000000-0000-4000-8000-000000000001',
  warehouseId = '00000000-0000-4000-8000-000000000002',
  actor = '00000000-0000-4000-8000-000000000003';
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
    fulfillmentOrder: { status: 'PICK_ASSIGNED', parentOrderId: 'order' },
  },
};
function fixture() {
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
  };
  const raw = jest.fn().mockResolvedValue([
    {
      allowed: true,
      eligible: true,
      manager: true,
      staff: true,
      warehouse: true,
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
  const allocation = new AllocationService(
    db as unknown as PrismaService,
    inventory as unknown as InventoryFacade,
    stock as AllocationStockReader,
    policy as AllocationPolicyPort,
    costs as AllocationCostPort,
    config,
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
    allocation,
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
          decisionReason: strategy,
          ruleVersion: 2,
        }),
      });
    },
  );
  it('routes missing total-cost prices to review with no stock effects', async () => {
    const f = fixture();
    f.policy.evaluate.mockResolvedValue({ strategy: 'TOTAL_COST' });
    f.costs.estimate.mockResolvedValue(null);
    await f.allocation.allocate(tenantId, 'order');
    expect(f.inventory.reserveFefo).not.toHaveBeenCalled();
    expect(f.order.update).toHaveBeenCalledWith({
      where: { id: 'order' },
      data: expect.objectContaining({
        status: 'MANUAL_REVIEW',
        holdReason: 'ALLOCATION_COST_INPUT_REQUIRED',
      }),
    });
  });
  it('rejects malformed province-region configuration before reserving', async () => {
    const f = fixture();
    jest.spyOn(f.config, 'get').mockReturnValue('{"01":"invalid"}');
    await expect(
      f.allocation.allocate(tenantId, 'order'),
    ).rejects.toMatchObject({ code: 'ALLOCATION.INVALID_REGION_CONFIG' });
    expect(f.inventory.reserveFefo).not.toHaveBeenCalled();
  });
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
