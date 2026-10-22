import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { WarehouseVisualLayoutService } from './warehouse-visual-layout.service';
import type { VisualPlanDto } from '../dto/warehouse-visual-layout.dto';

const run = process.env['ORCA_DB_TEST_APP_URL'] ? describe : describe.skip;
run(
  'visual warehouse layout with restricted PostgreSQL and live assignments',
  () => {
    let owner: PrismaService,
      db: PrismaService,
      service: WarehouseVisualLayoutService;
    let managerId: string,
      adminId: string,
      warehouseId: string,
      zoneId: string,
      binId: string;
    const context = (
      action: OrcaDatabaseContext['action'] = 'warehouse_layout.update',
      platformUserId = managerId,
    ): OrcaDatabaseContext => ({
      actorScope: 'PLATFORM',
      platformUserId,
      warehouseId,
      action,
    });
    const plan = (): VisualPlanDto => ({
      schemaVersion: 1,
      width: 32,
      depth: 32,
      zones: [{ zoneId, x: 1, z: 1, width: 10, depth: 10 }],
      bins: [{ binId, x: 1, z: 1 }],
    });
    beforeAll(async () => {
      const appUrl = new URL(process.env['ORCA_DB_TEST_APP_URL'] ?? ''),
        ownerUrl = new URL(process.env['ORCA_DB_TEST_OWNER_URL'] ?? '');
      if (
        !['localhost', '127.0.0.1'].includes(appUrl.hostname) ||
        !appUrl.pathname.endsWith('_test') ||
        appUrl.host !== ownerUrl.host ||
        appUrl.pathname !== ownerUrl.pathname ||
        process.env['ORCA_DISPOSABLE_DB'] !== '1'
      )
        throw new Error('Fresh matching disposable loopback database required');
      owner = new PrismaService({
        datasources: { db: { url: ownerUrl.toString() } },
      });
      db = new PrismaService({
        datasources: { db: { url: appUrl.toString() } },
      });
      const [role] = await db.$queryRaw<
        { rolsuper: boolean; rolbypassrls: boolean }[]
      >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
      expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
      service = new WarehouseVisualLayoutService(db);
      for (const code of ['WAREHOUSE_MANAGER', 'ORCA_ADMIN']) {
        const role = await owner.role.upsert({
          where: { code },
          create: { code, name: code },
          update: {},
        });
        const user = await owner.platformUser.create({
          data: {
            email: `visual-${randomUUID()}@example.test`,
            fullName: 'Synthetic visual test actor',
            passwordHash: 'synthetic-only',
            status: 'ACTIVE',
          },
        });
        await owner.platformUserRole.create({
          data: { platformUserId: user.id, roleId: role.id },
        });
        if (code === 'WAREHOUSE_MANAGER') managerId = user.id;
        else adminId = user.id;
      }
    });
    beforeEach(async () => {
      const w = await owner.warehouse.create({
        data: {
          code: `VIS-${randomUUID()}`,
          name: 'Synthetic visual warehouse',
          address: 'Test street',
          provinceCode: '01',
          wardCode: '001',
          latitude: 0,
          longitude: 0,
          dailyCapacity: 10,
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      warehouseId = w.id;
      await owner.platformUserWarehouse.create({
        data: { platformUserId: managerId, warehouseId },
      });
      const zone = await owner.warehouseZone.create({
        data: {
          warehouseId,
          code: 'STORE',
          zoneType: 'STORAGE',
          isActive: true,
        },
      });
      zoneId = zone.id;
      const bin = await owner.binLocation.create({
        data: {
          warehouseId,
          zoneId,
          code: 'BIN-1',
          barcode: randomUUID(),
          maxWeightG: 1000,
          maxVolumeM3: '1',
          isActive: true,
        },
      });
      binId = bin.id;
    });
    // Immutable history is intentionally left in this disposable DB until the runner destroys it.
    afterAll(async () => {
      await db?.$disconnect();
      await owner?.$disconnect();
    });
    const save = (expectedRevision = 0, value = plan()) =>
      service.save(context(), warehouseId, { expectedRevision, plan: value });
    it('shares a saved layout with Admin reads, without changing physical/catalog state', async () => {
      const before = await owner.warehouse.findUnique({
        where: { id: warehouseId },
      });
      const beforeBin = await owner.binLocation.findUnique({
        where: { id: binId },
      });
      expect(
        await service.read(context('warehouse_layout.read'), warehouseId),
      ).toEqual({ revision: 0, plan: null, savedAt: null });
      expect((await save()).revision).toBe(1);
      expect(
        (
          await service.read(
            context('warehouse_layout.read', adminId),
            warehouseId,
          )
        ).plan,
      ).toEqual(plan());
      expect(
        await owner.warehouse.findUnique({ where: { id: warehouseId } }),
      ).toEqual(before);
      expect(
        await owner.binLocation.findUnique({ where: { id: binId } }),
      ).toEqual(beforeBin);
      expect(
        await owner.inventoryTransaction.count({ where: { warehouseId } }),
      ).toBe(0);
    });
    it('replays the same committed save and does not append no-op revisions', async () => {
      const first = await save();
      expect(await save()).toEqual(first);
      expect(await save(1)).toEqual(first);
      expect(
        await owner.warehouseVisualLayout.count({ where: { warehouseId } }),
      ).toBe(1);
    });
    it('serializes competing writers and preserves the winner', async () => {
      const a = plan(),
        b = plan();
      b.zones[0]!.x = 15;
      const results = await Promise.allSettled([save(0, a), save(0, b)]);
      expect(
        results.filter((value) => value.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        results.filter((value) => value.status === 'rejected'),
      ).toHaveLength(1);
      expect(
        await owner.warehouseVisualLayout.count({ where: { warehouseId } }),
      ).toBe(1);
    });
    it('requires the current revision for changed positions', async () => {
      await save();
      const changed = plan();
      changed.bins[0]!.x = 2;
      await expect(save(0, changed)).rejects.toMatchObject({
        code: 'WAREHOUSE.LAYOUT_STALE',
      });
      expect((await save(1, changed)).revision).toBe(2);
    });
    it.each(['foreign', 'overlap', 'outside'])(
      'rejects %s plans before saving',
      async (kind) => {
        const value = plan();
        if (kind === 'foreign') value.bins[0]!.binId = randomUUID();
        if (kind === 'outside') value.bins[0]!.x = 11;
        if (kind === 'overlap') {
          const zone = await owner.warehouseZone.create({
            data: {
              warehouseId,
              code: 'PACK',
              zoneType: 'PACKING',
              isActive: true,
            },
          });
          value.zones.push({ ...value.zones[0]!, zoneId: zone.id });
        }
        await expect(save(0, value)).rejects.toMatchObject({
          code: 'WAREHOUSE.LAYOUT_INVALID',
        });
        expect(
          await owner.warehouseVisualLayout.count({ where: { warehouseId } }),
        ).toBe(0);
      },
    );
    it('revoking assignment denies reads/writes using the old context', async () => {
      await save();
      await owner.platformUserWarehouse.updateMany({
        where: { warehouseId, platformUserId: managerId },
        data: { revokedAt: new Date() },
      });
      await expect(
        service.read(context('warehouse_layout.read'), warehouseId),
      ).rejects.toBeDefined();
      await expect(save()).rejects.toBeDefined();
    });
    it('Admin cannot create visual revisions', async () => {
      await expect(
        service.save(context('warehouse_layout.update', adminId), warehouseId, {
          expectedRevision: 0,
          plan: plan(),
        }),
      ).rejects.toBeDefined();
    });
    it('history rejects direct updates/deletes even with fixture owner privileges', async () => {
      await save();
      await expect(
        owner.warehouseVisualLayout.updateMany({
          where: { warehouseId },
          data: { revision: 2 },
        }),
      ).rejects.toBeDefined();
      await expect(
        owner.warehouseVisualLayout.deleteMany({ where: { warehouseId } }),
      ).rejects.toBeDefined();
    });
    it('saves the supported 1,000-bin plan through all DB guards', async () => {
      const extra = Array.from({ length: 999 }, () => ({
        id: randomUUID(),
        warehouseId,
        zoneId,
        code: randomUUID(),
        barcode: randomUUID(),
        maxWeightG: 1000,
        maxVolumeM3: '1',
        isActive: true,
      }));
      await owner.binLocation.createMany({ data: extra });
      const value = plan();
      value.width = 64;
      value.depth = 64;
      value.zones[0]!.width = 40;
      value.zones[0]!.depth = 30;
      value.bins = [binId, ...extra.map((bin) => bin.id)].map((id, index) => ({
        binId: id,
        x: index % 40,
        z: Math.floor(index / 40),
      }));
      const saved = await save(0, value);
      expect(saved.plan?.bins).toHaveLength(1000);
    });
    it('denies inactive warehouse saves', async () => {
      await owner.warehouse.update({
        where: { id: warehouseId },
        data: { status: 'INACTIVE' },
      });
      await expect(save()).rejects.toMatchObject({
        code: 'WAREHOUSE.LAYOUT_IN_USE',
      });
    });
    it('does not grant the integration worker access to visual layouts', async () => {
      const [grants] = await owner.$queryRaw<
        { read: boolean; write: boolean }[]
      >`SELECT has_table_privilege('orca_worker_app','warehouse_visual_layouts','SELECT') AS read, has_table_privilege('orca_worker_app','warehouse_visual_layouts','INSERT') AS write`;
      expect(grants).toEqual({ read: false, write: false });
    });
    it('DB guard rejects invalid geometry when bypassing the service', async () => {
      const value = plan();
      value.bins[0]!.x = 30;
      await expect(
        db.withOrcaActor(context(), (tx) =>
          tx.warehouseVisualLayout.create({
            data: {
              warehouseId,
              revision: 1,
              plan: JSON.parse(JSON.stringify(value)),
              createdByPlatformUserId: managerId,
            },
          }),
        ),
      ).rejects.toBeDefined();
    });
  },
);
