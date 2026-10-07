import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaService, type OrcaDatabaseContext } from '@smartchain/db';
import { PrismaWarehouseRepository } from './prisma-warehouse.repository';

const run = process.env['ORCA_DB_TEST_APP_URL'] ? describe : describe.skip;
const warehouseId = '00000400-0000-0000-0000-000000000001';
const admin: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-0000-0000-000000000001',
  action: 'warehouse_status.read',
};
const manager: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-4000-8000-000000000099',
  action: 'warehouse.update',
  warehouseId,
};
run('RP3 warehouse lifecycle, downtime and live assignments', () => {
  let db: PrismaService;
  let owner: PrismaService;
  let repo: PrismaWarehouseRepository;
  const downtimes: string[] = [];
  beforeAll(() => {
    const url = new URL(process.env['ORCA_DB_TEST_APP_URL'] ?? '');
    const ownerUrl = new URL(process.env['ORCA_DB_TEST_OWNER_URL'] ?? '');
    if (
      !url.pathname.endsWith('_test') ||
      !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      url.host !== ownerUrl.host ||
      url.pathname !== ownerUrl.pathname ||
      ownerUrl.username !== 'postgres'
    )
      throw new Error('Only matching disposable loopback test databases');
    db = new PrismaService({ datasources: { db: { url: url.toString() } } });
    owner = new PrismaService({
      datasources: { db: { url: ownerUrl.toString() } },
    });
    repo = new PrismaWarehouseRepository(db);
  });
  afterAll(async () => {
    await owner?.warehouseBlackout.deleteMany({
      where: { id: { in: downtimes } },
    });
    await db?.$disconnect();
    await owner?.$disconnect();
  });
  const create = async () => {
    const w = await repo.create(
      { ...admin, action: 'warehouse.create' },
      {
        code: `OPS-${randomUUID().slice(0, 8)}`,
        name: 'Synthetic warehouse',
        address: 'Synthetic street',
        provinceCode: '48',
        wardCode: 'TEST',
        latitude: 0,
        longitude: 0,
        dailyCapacity: 10,
        region: 'CENTRAL',
      },
    );
    await owner.platformUserWarehouse.create({
      data: {
        platformUserId: manager.platformUserId as string,
        warehouseId: w.id,
      },
    });
    return w;
  };
  it('serializes Manager metadata edits; Admin cannot edit metadata and revoked assignments take effect', async () => {
    const w = await create();
    const context = { ...manager, warehouseId: w.id };
    const results = await Promise.allSettled([
      repo.update(context, {
        id: w.id,
        expectedVersion: w.version,
        dailyCapacity: 20,
      }),
      repo.update(context, {
        id: w.id,
        expectedVersion: w.version,
        dailyCapacity: 30,
      }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      results
        .filter((r) => r.status === 'rejected')
        .map((r) =>
          r.status === 'rejected' ? (r.reason as { code: string }).code : '',
        ),
    ).toEqual(['WAREHOUSE.STALE']);
    await expect(
      repo.update(
        { ...admin, action: 'warehouse.update', warehouseId: w.id },
        { id: w.id, expectedVersion: w.version + 1, name: 'Forbidden' },
      ),
    ).rejects.toBeDefined();
    await expect(
      repo.update(context, {
        id: w.id,
        expectedVersion: w.version + 1,
        operatingStartMinute: 900,
        operatingEndMinute: 800,
      }),
    ).rejects.toMatchObject({ code: 'WAREHOUSE.INVALID_HOURS' });
    await owner.platformUserWarehouse.updateMany({
      where: { platformUserId: manager.platformUserId, warehouseId: w.id },
      data: { revokedAt: new Date() },
    });
    expect(
      await repo.findById({ ...context, action: 'warehouse.read' }, w.id),
    ).toBeNull();
    await expect(
      repo.schedule({ ...context, action: 'warehouse_downtime.create' }, w.id, {
        startAt: new Date(),
        endAt: new Date(Date.now() + 60000),
        reason: 'Maintenance',
        operationKey: randomUUID(),
        expectedVersion: 2,
      }),
    ).rejects.toMatchObject({ code: 'WAREHOUSE.NOT_FOUND' });
  });
  it('keeps Manager layout writes assignment-bound when the same user also holds Admin', async () => {
    const role = await owner.role.findFirstOrThrow({
      where: { code: 'ORCA_ADMIN' },
    });
    const grant = await owner.platformUserRole.create({
      data: {
        platformUserId: manager.platformUserId as string,
        roleId: role.id,
      },
    });
    try {
      const w = await repo.create(
        { ...admin, action: 'warehouse.create' },
        {
          code: `UNASSIGNED-${randomUUID().slice(0, 8)}`,
          name: 'Unassigned warehouse',
          address: 'Synthetic street',
          provinceCode: '48',
          wardCode: 'TEST',
          latitude: 0,
          longitude: 0,
          dailyCapacity: 10,
          region: 'CENTRAL',
        },
      );
      await expect(
        db.withOrcaActor(
          { ...manager, action: 'warehouse_layout.create', warehouseId: w.id },
          (tx) =>
            tx.warehouseZone.create({
              data: {
                warehouseId: w.id,
                code: 'FORBIDDEN',
                isActive: true,
                zoneType: 'STORAGE',
              },
            }),
        ),
      ).rejects.toBeDefined();
      expect(
        await owner.warehouseZone.count({ where: { warehouseId: w.id } }),
      ).toBe(0);
    } finally {
      await owner.platformUserRole.delete({ where: { id: grant.id } });
    }
  });
  it('reviews all seller stock, blocks closure and retains stock and history', async () => {
    expect((await repo.outstanding(admin, warehouseId)).stockUnits).toBe(17);
    const before = await repo.findById(
      { ...admin, action: 'warehouse.read' },
      warehouseId,
    );
    if (!before) throw new Error('Fixture missing');
    await expect(
      repo.setStatus(
        { ...admin, action: 'warehouse_status.update', warehouseId },
        {
          id: warehouseId,
          status: 'INACTIVE',
          expectedVersion: before.version,
          reason: 'Closure',
        },
      ),
    ).rejects.toMatchObject({ code: 'WAREHOUSE.IN_USE' });
    expect(
      (await repo.findById({ ...admin, action: 'warehouse.read' }, warehouseId))
        ?.version,
    ).toBe(before.version);
    expect((await repo.outstanding(admin, warehouseId)).stockUnits).toBe(17);
  });
  it('rejects invalid interval, persists concurrent retry once, denies changed-key payload and Admin scheduling', async () => {
    const w = await create();
    const context = {
      ...manager,
      warehouseId: w.id,
      action: 'warehouse_downtime.create' as const,
    };
    const command = {
      startAt: new Date(Date.now() + 3600000),
      endAt: new Date(Date.now() + 7200000),
      reason: 'Maintenance',
      operationKey: randomUUID(),
      expectedVersion: w.version,
    };
    await expect(
      repo.schedule(context, w.id, { ...command, endAt: command.startAt }),
    ).rejects.toMatchObject({ code: 'WAREHOUSE.INVALID_INTERVAL' });
    const [a, b] = await Promise.all([
      repo.schedule(context, w.id, command),
      repo.schedule(context, w.id, command),
    ]);
    downtimes.push(a.id);
    expect(a.id).toBe(b.id);
    await expect(
      repo.schedule(context, w.id, {
        ...command,
        reason: 'Changed maintenance',
      }),
    ).rejects.toMatchObject({ code: 'WAREHOUSE.RETRY_CONFLICT' });
    await expect(
      repo.schedule(
        { ...admin, action: 'warehouse_downtime.create', warehouseId: w.id },
        w.id,
        { ...command, operationKey: randomUUID() },
      ),
    ).rejects.toBeDefined();
    expect(
      await repo.downtime(
        { ...context, action: 'warehouse_downtime.read' },
        w.id,
      ),
    ).toHaveLength(1);
    const audit = await db.withOrcaActor(
      { ...admin, action: 'outbox.read' },
      (tx) =>
        tx.outboxEvent.count({
          where: { aggregateId: w.id, type: 'warehouse.downtime_scheduled' },
        }),
    );
    expect(audit).toBe(1);
  });
  it('excludes stock only during current downtime and blocks new allocation while keeping stock visible', async () => {
    const before = await repo.findById(
      { ...admin, action: 'warehouse.read' },
      warehouseId,
    );
    if (!before) throw new Error('Missing warehouse');
    const eligible = () =>
      db.withOrcaActor(
        { ...manager, action: 'inventory.read' },
        (tx) =>
          tx.$queryRaw<
            Array<{ eligible: boolean }>
          >`SELECT orca_stock_storage_eligible('00000700-0000-0000-0000-000000000001'::uuid) AS eligible`,
      );
    expect((await eligible())[0]?.eligible).toBe(true);
    const row = await repo.schedule(
      { ...manager, action: 'warehouse_downtime.create' },
      warehouseId,
      {
        startAt: new Date(Date.now() - 60000),
        endAt: new Date(Date.now() + 3600000),
        reason: 'Synthetic downtime',
        operationKey: randomUUID(),
        expectedVersion: before.version,
      },
    );
    downtimes.push(row.id);
    expect((await eligible())[0]?.eligible).toBe(false);
    expect((await repo.outstanding(admin, warehouseId)).stockUnits).toBe(17);
    // Trigger must run even before parent-order FK validation, with no allocation inserted.
    await expect(
      owner.$executeRaw`INSERT INTO fulfillment_orders(id,tenant_id,parent_order_id,warehouse_id,sequence_no,cod_amount,chargeable_weight_g,status,updated_at) VALUES(gen_random_uuid(),'00000100-0000-0000-0000-000000000001'::uuid,gen_random_uuid(),${warehouseId}::uuid,1,0,100,'CREATED',now())`,
    ).rejects.toMatchObject({
      meta: expect.objectContaining({ code: '23514' }),
    });
    await owner.warehouseBlackout.delete({ where: { id: row.id } });
    expect((await eligible())[0]?.eligible).toBe(true);
  });
});
