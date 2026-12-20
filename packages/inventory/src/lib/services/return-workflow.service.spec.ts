import type { Prisma } from '@prisma/client';
import type { OrcaRlsContext, PrismaService } from '@orca/db';

import type { InventoryClock } from '../adapters/inventory-clock';
import { ReturnWorkflowService } from './return-workflow.service';

const tenantId = '00000100-0000-4000-8000-000000000001';
const sellerUserId = '00000200-0000-4000-8000-000000000001';
const warehouseA = '00000300-0000-4000-8000-000000000001';
const warehouseB = '00000300-0000-4000-8000-000000000002';

const tenantContext: OrcaRlsContext = {
  actorScope: 'TENANT',
  tenantId,
  sellerUserId,
  action: 'returns.read',
};

describe('Return PDF access', () => {
  const owner = { ...tenantContext, warehouseId: warehouseA };
  const platform: OrcaRlsContext = {
    actorScope: 'PLATFORM',
    platformUserId: sellerUserId,
    action: 'returns.read',
    warehouseId: warehouseA,
  };
  const returnId = '00000400-0000-4000-8000-000000000001';
  const id = '00000500-0000-4000-8000-000000000001';
  const labelUrl = `shipment-labels/${tenantId}/${id}.pdf`;
  const shipment = {
    id,
    tenantId,
    warehouseId: warehouseA,
    returnOrderId: returnId,
    active: true,
    direction: 'RETURN',
    status: 'DELIVERED',
    labelUrl,
    carrier: { code: 'GHTK' },
  };

  function setup(changes: Partial<typeof shipment> = {}, allowed = true) {
    const row = { ...shipment, ...changes };
    const findFirst = jest.fn().mockResolvedValue(null);
    const findMany = jest.fn().mockResolvedValue([
      {
        id: returnId,
        tenantId,
        requestedAt: new Date(),
        orcaReturnLineReturnOrderId: [],
        orcaShipmentReturnOrderId: [row],
      },
    ]);
    const tx = {
      shipment: { findFirst },
      returnOrder: { findMany },
      inventoryTransaction: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([{ allowed }]),
    } as unknown as Prisma.TransactionClient;
    const db = {
      withOrcaContext: (
        _context: OrcaRlsContext,
        work: (client: Prisma.TransactionClient) => Promise<unknown>,
      ) => work(tx),
    } as unknown as PrismaService;
    return {
      service: new ReturnWorkflowService(db, { now: () => new Date() }),
      findFirst,
      findMany,
    };
  }

  it('matches the exact seller, warehouse, return and active PDF before returning the key', async () => {
    const { service, findFirst } = setup();
    findFirst.mockResolvedValue({ id });
    expect((await service.list(owner)).items[0]?.reverseLabelShipmentId).toBe(
      id,
    );
    await expect(service.returnLabelKey(owner, returnId, id)).resolves.toBe(
      labelUrl,
    );
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        id,
        tenantId,
        warehouseId: warehouseA,
        returnOrderId: returnId,
        direction: 'RETURN',
        active: true,
        status: { not: 'CANCELLED' },
        labelUrl,
      },
      select: { id: true },
    });
  });

  it.each([{ warehouseId: warehouseB }, { tenantId: sellerUserId }])(
    'denies a missing match in scope %j',
    async (scope) => {
      const { service, findFirst } = setup();
      await expect(
        service.returnLabelKey({ ...owner, ...scope }, returnId, id),
      ).rejects.toThrow();
      expect(findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining(scope) }),
      );
    },
  );

  it.each([
    { active: false },
    { status: 'CANCELLED' },
    { direction: 'OUTBOUND' },
    { labelUrl: 'other.pdf' },
    { labelUrl: labelUrl.replace('.pdf', '.html') },
  ])('hides an unavailable label %j', async (changes) => {
    const { service } = setup(changes);
    expect(
      (await service.list(owner)).items[0]?.reverseLabelShipmentId,
    ).toBeNull();
  });

  it('hides the seller label from platform users', async () => {
    const { service, findFirst } = setup();
    expect(
      (await service.list(platform)).items[0]?.reverseLabelShipmentId,
    ).toBeNull();
    await expect(
      service.returnLabelKey(platform, returnId, id),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('rejects a failed live owner check before listing or reading a label', async () => {
    const { service, findMany, findFirst } = setup({}, false);
    await expect(service.list(owner)).rejects.toMatchObject({
      category: 'AUTHORIZATION',
    });
    await expect(
      service.returnLabelKey(owner, returnId, id),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    expect(findMany).not.toHaveBeenCalled();
    expect(findFirst).not.toHaveBeenCalled();
  });
});

describe('ReturnWorkflowService.sellerWarehouses (P2-4)', () => {
  const fixedNow = new Date('2026-12-02T12:00:00.000Z');
  const clock: InventoryClock = { now: () => fixedNow };

  function makeService(overrides: {
    returnOrders?: Array<{ originWarehouseId: string }>;
    fulfillmentOrders?: Array<{ warehouseId: string }>;
    warehouses?: Array<{ id: string; code: string; name: string }>;
  }) {
    const returnFindMany = jest
      .fn()
      .mockResolvedValue(overrides.returnOrders ?? []);
    const foFindMany = jest
      .fn()
      .mockResolvedValue(overrides.fulfillmentOrders ?? []);
    const warehouseFindMany = jest
      .fn()
      .mockResolvedValue(overrides.warehouses ?? []);
    const raw = jest.fn().mockResolvedValue([{ allowed: true }]);
    const tx = {
      returnOrder: { findMany: returnFindMany },
      fulfillmentOrder: { findMany: foFindMany },
      warehouse: { findMany: warehouseFindMany },
      $queryRaw: raw,
    } as unknown as Prisma.TransactionClient;
    const db = {
      withOrcaContext: jest.fn(
        (
          _ctx: OrcaRlsContext,
          work: (client: Prisma.TransactionClient) => Promise<unknown>,
        ) => work(tx),
      ),
    } as unknown as PrismaService;
    return {
      service: new ReturnWorkflowService(db, clock),
      returnFindMany,
      foFindMany,
      warehouseFindMany,
    };
  }

  it('rejects non-tenant actors with FORBIDDEN', async () => {
    const { service } = makeService({});
    await expect(
      service.sellerWarehouses({
        actorScope: 'PLATFORM',
        platformUserId: '00000200-0000-4000-8000-000000000099',
        action: 'returns.read',
        warehouseId: warehouseA,
      }),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
  });

  it('short-circuits to empty list without querying warehouses when none exist', async () => {
    const { service, warehouseFindMany } = makeService({
      returnOrders: [],
      fulfillmentOrders: [],
    });
    const res = await service.sellerWarehouses(tenantContext);
    expect(res).toEqual({ items: [] });
    expect(warehouseFindMany).not.toHaveBeenCalled();
  });

  it('merges distinct origin warehouses from return orders and 7-day delivered outbound parcels', async () => {
    const items = [
      { id: warehouseA, code: 'HN-OLD', name: 'Kho cũ Hà Nội' },
      { id: warehouseB, code: 'HCM-NEW', name: 'Kho mới TP.HCM' },
    ];
    const { service, returnFindMany, foFindMany, warehouseFindMany } =
      makeService({
        returnOrders: [{ originWarehouseId: warehouseA }],
        fulfillmentOrders: [
          { warehouseId: warehouseA },
          { warehouseId: warehouseB },
        ],
        warehouses: items,
      });

    const res = await service.sellerWarehouses(tenantContext);
    expect(res).toEqual({ items });
    expect(returnFindMany).toHaveBeenCalledWith({
      where: { tenantId },
      select: { originWarehouseId: true },
      distinct: ['originWarehouseId'],
    });
    expect(foFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId }),
        select: { warehouseId: true },
        distinct: ['warehouseId'],
      }),
    );
    expect(warehouseFindMany).toHaveBeenCalledWith({
      where: {
        id: { in: [warehouseA, warehouseB] },
        ownershipScope: 'PLATFORM',
        deletedAt: null,
      },
      select: { id: true, code: true, name: true },
      orderBy: [{ code: 'asc' }, { id: 'asc' }],
    });
  });
});
