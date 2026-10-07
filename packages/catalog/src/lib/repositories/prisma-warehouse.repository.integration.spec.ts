import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaService, type OrcaDatabaseContext } from '@smartchain/db';

import { PrismaWarehouseRepository } from './prisma-warehouse.repository';

const runPostgres = process.env['ORCA_DB_TEST_APP_URL']
  ? describe
  : describe.skip;
const admin: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-0000-0000-000000000001',
  action: 'warehouse.read',
};
const seller: OrcaDatabaseContext = {
  actorScope: 'TENANT',
  sellerUserId: '00000200-0000-0000-0000-000000000001',
  tenantId: '00000100-0000-0000-0000-000000000001',
  action: 'warehouse.read',
};
const staff: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-0000-0000-000000000004',
  action: 'warehouse.read',
};
const warehouseId = '00000400-0000-0000-0000-000000000001';

runPostgres('PrismaWarehouseRepository ORCA ownership with real RLS', () => {
  let db: PrismaService;
  let repository: PrismaWarehouseRepository;

  beforeAll(() => {
    const url = new URL(process.env['ORCA_DB_TEST_APP_URL'] ?? '');
    if (
      !url.pathname.endsWith('_test') ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    )
      throw new Error(
        'Warehouse tests require a loopback disposable *_test DB',
      );
    db = new PrismaService({ datasources: { db: { url: url.toString() } } });
    repository = new PrismaWarehouseRepository(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  function command() {
    return {
      code: `TEST-${randomUUID()}`,
      name: 'Test ORCA warehouse',
      address: 'Synthetic street',
      provinceCode: 'TEST',
      districtCode: 'TEST',
      wardCode: 'TEST',
      latitude: 0,
      longitude: 0,
      dailyCapacity: 10,
    };
  }

  it('creates platform ownership and shares warehouse metadata across sellers', async () => {
    const created = await repository.create(
      { ...admin, action: 'warehouse.create' },
      command(),
    );
    const visible = await repository.findById(seller, created.id);
    expect(created.tenantId).toBeNull();
    expect(visible?.id).toBe(created.id);
    const otherSeller: OrcaDatabaseContext = {
      ...seller,
      tenantId: '00000100-0000-0000-0000-000000000002',
      sellerUserId: '00000200-0000-0000-0000-000000000003',
    };
    expect((await repository.findById(otherSeller, created.id))?.id).toBe(
      created.id,
    );
  });

  it('rejects seller warehouse creation without creating a row', async () => {
    const data = command();
    await expect(
      repository.create({ ...seller, action: 'warehouse.create' }, data),
    ).rejects.toBeDefined();
    expect(
      (await repository.list(admin, { limit: 100, search: data.code })).items,
    ).toEqual([]);
  });

  it('lists only live assigned warehouses for warehouse staff', async () => {
    const page = await repository.list(staff, { limit: 100 });
    expect(page.items.map((row) => row.id)).toEqual([warehouseId]);
  });

  it('changes status and records the platform actor in the same transaction', async () => {
    const created = await repository.create(
      { ...admin, action: 'warehouse.create' },
      command(),
    );
    const changed = await repository.setStatus(
      { ...admin, action: 'warehouse_status.update', warehouseId: created.id },
      {
        id: created.id,
        status: 'INACTIVE',
        expectedVersion: created.version,
        reason: 'Maintenance',
      },
    );
    const events = await db.withOrcaActor(
      { ...admin, action: 'outbox.read' },
      (tx) =>
        tx.outboxEvent.findMany({
          where: { aggregateId: created.id, type: 'warehouse.status_changed' },
        }),
    );
    expect(changed?.status).toBe('INACTIVE');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      tenantId: null,
      ownerScope: 'PLATFORM',
      warehouseId: created.id,
      payload: {
        actorPlatformUserId: admin.platformUserId,
        after: expect.objectContaining({
          status: 'INACTIVE',
          status_reason: 'Maintenance',
        }),
      },
    });
    await repository.setStatus(
      { ...admin, action: 'warehouse_status.update' },
      {
        id: created.id,
        status: 'INACTIVE',
        expectedVersion: created.version,
        reason: 'Maintenance',
      },
    );
    expect(
      await db.withOrcaActor({ ...admin, action: 'outbox.read' }, (tx) =>
        tx.outboxEvent.count({
          where: { aggregateId: created.id, type: 'warehouse.status_changed' },
        }),
      ),
    ).toBe(1);
  });

  it('denies warehouse staff metadata writes and keeps the original name', async () => {
    const before = await repository.findById(staff, warehouseId);
    await expect(
      repository.update(
        { ...staff, action: 'warehouse.update' },
        { id: warehouseId, name: 'Forbidden', expectedVersion: 1 },
      ),
    ).rejects.toBeDefined();
    expect((await repository.findById(staff, warehouseId))?.name).toBe(
      before?.name,
    );
  });
});
