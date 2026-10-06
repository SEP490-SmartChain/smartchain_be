import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { type OrcaRlsContext, PrismaService } from '@smartchain/db';
import { PrismaWarehouseRepository } from './prisma-warehouse.repository';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

jest.setTimeout(30000);

const hasDbEnv = Boolean(
  process.env['AUTH_TEST_OWNER_URL'] && process.env['AUTH_TEST_APP_URL'],
);

const describeIntegration = hasDbEnv ? describe : describe.skip;

describeIntegration('PrismaWarehouseRepository (Integration)', () => {
  let app: INestApplication;
  let ownerDb: PrismaClient;
  let appDb: PrismaService;
  let repository: PrismaWarehouseRepository;
  let platformAdminId: string;
  let warehouseManagerId: string;
  let sellerOwnerRoleId: string;
  const createdWarehouseIds: string[] = [];
  const createdTenantIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdAssignmentIds: string[] = [];

  beforeAll(async () => {
    ownerDb = new PrismaClient({
      datasourceUrl: process.env['AUTH_TEST_OWNER_URL'],
    });

    appDb = new PrismaService({
      datasourceUrl: process.env['AUTH_TEST_APP_URL'],
    });

    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: PrismaService, useValue: appDb },
        PrismaWarehouseRepository,
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    repository = app.get(PrismaWarehouseRepository);

    const adminRole = await ownerDb.role.upsert({
      where: { code: 'ORCA_ADMIN' },
      create: { code: 'ORCA_ADMIN', name: 'ORCA Admin' },
      update: {},
    });

    const sellerRole = await ownerDb.role.upsert({
      where: { code: 'SELLER_OWNER' },
      create: { code: 'SELLER_OWNER', name: 'Seller Owner' },
      update: {},
    });
    sellerOwnerRoleId = sellerRole.id;

    platformAdminId = randomUUID();
    await ownerDb.platformUser.create({
      data: {
        id: platformAdminId,
        email: `orca-admin-${platformAdminId}@example.test`,
        passwordHash: 'dummy_hash',
        fullName: 'ORCA Admin',
        status: 'ACTIVE',
      },
    });

    await ownerDb.platformUserRole.create({
      data: {
        platformUserId: platformAdminId,
        roleId: adminRole.id,
      },
    });

    const managerRole = await ownerDb.role.upsert({
      where: { code: 'WAREHOUSE_MANAGER' },
      create: { code: 'WAREHOUSE_MANAGER', name: 'Warehouse Manager' },
      update: {},
    });
    warehouseManagerId = randomUUID();
    await ownerDb.platformUser.create({
      data: {
        id: warehouseManagerId,
        email: `wh-manager-${warehouseManagerId}@example.test`,
        passwordHash: 'dummy_hash',
        fullName: 'Warehouse Manager',
        status: 'ACTIVE',
      },
    });
    await ownerDb.platformUserRole.create({
      data: { platformUserId: warehouseManagerId, roleId: managerRole.id },
    });
  });

  afterAll(async () => {
    // Cleanup
    await ownerDb.outboxEvent.deleteMany({
      where: { warehouseId: { in: createdWarehouseIds } },
    });
    await ownerDb.platformUserWarehouse.deleteMany({
      where: { id: { in: createdAssignmentIds } },
    });
    await ownerDb.warehouse.deleteMany({
      where: { id: { in: createdWarehouseIds } },
    });
    await ownerDb.userRole.deleteMany({
      where: { userId: { in: createdUserIds } },
    });
    await ownerDb.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await ownerDb.tenant.deleteMany({
      where: { id: { in: createdTenantIds } },
    });
    await ownerDb.platformUserRole.deleteMany({
      where: { platformUserId: { in: [platformAdminId, warehouseManagerId] } },
    });
    await ownerDb.platformUser.deleteMany({
      where: { id: { in: [platformAdminId, warehouseManagerId] } },
    });

    await ownerDb.$disconnect();
    await appDb.$disconnect();
    await app.close();
  });

  describe('Warehouse RLS and Basic operations', () => {
    it('enforces cross-tenant RLS isolation', async () => {
      const tenantAId = randomUUID();
      const tenantBId = randomUUID();
      createdTenantIds.push(tenantAId, tenantBId);

      await ownerDb.tenant.createMany({
        data: [
          {
            id: tenantAId,
            slug: `a-${randomUUID().slice(0, 6)}`,
            name: 'Tenant A',
            status: 'ACTIVE',
          },
          {
            id: tenantBId,
            slug: `b-${randomUUID().slice(0, 6)}`,
            name: 'Tenant B',
            status: 'ACTIVE',
          },
        ],
      });

      const userAId = randomUUID();
      const userBId = randomUUID();
      createdUserIds.push(userAId, userBId);
      await ownerDb.user.createMany({
        data: [
          {
            id: userAId,
            tenantId: tenantAId,
            email: `usera-${userAId}@example.test`,
            fullName: 'User A',
            passwordHash: 'dummy_hash',
            status: 'ACTIVE',
          },
          {
            id: userBId,
            tenantId: tenantBId,
            email: `userb-${userBId}@example.test`,
            fullName: 'User B',
            passwordHash: 'dummy_hash',
            status: 'ACTIVE',
          },
        ],
      });

      await ownerDb.userRole.createMany({
        data: [
          {
            userId: userAId,
            tenantId: tenantAId,
            roleId: sellerOwnerRoleId,
          },
          {
            userId: userBId,
            tenantId: tenantBId,
            roleId: sellerOwnerRoleId,
          },
        ],
      });

      // 1. Direct creation from TENANT context must be blocked by RLS (orca_create_guard)
      await expect(
        repository.create(
          {
            tenantId: tenantAId,
            code: `WHA-${randomUUID().slice(0, 6)}`,
            name: 'WH A',
            address: '123 A',
            provinceCode: '01',
            districtCode: '001',
            wardCode: '00001',
            latitude: 10.0,
            longitude: 106.0,
            dailyCapacity: 100,
          },
          {
            actorScope: 'TENANT',
            sellerUserId: userAId,
            tenantId: tenantAId,
            action: 'warehouse.create',
          },
        ),
      ).rejects.toThrow();

      // 2. Create legacy warehouse for Tenant A via ownerDb
      const whAId = randomUUID();
      createdWarehouseIds.push(whAId);
      await ownerDb.warehouse.create({
        data: {
          id: whAId,
          tenantId: tenantAId,
          ownershipScope: 'LEGACY_TENANT',
          code: `WHA-${randomUUID().slice(0, 6)}`,
          name: 'WH A',
          address: '123 A',
          provinceCode: '01',
          districtCode: '001',
          wardCode: '00001',
          latitude: 10.0,
          longitude: 106.0,
          dailyCapacity: 100,
        },
      });

      // 3. Tenant B listing warehouses should NOT see Tenant A's warehouse
      const listedB = await repository.list(
        tenantBId,
        { limit: 10 },
        {
          actorScope: 'TENANT',
          sellerUserId: userBId,
          tenantId: tenantBId,
          action: 'warehouse.read',
        },
      );
      expect(listedB.items.find((w) => w.id === whAId)).toBeUndefined();

      // 4. Tenant A listing warehouses DOES see its own warehouse
      const listedA = await repository.list(
        tenantAId,
        { limit: 10 },
        {
          actorScope: 'TENANT',
          sellerUserId: userAId,
          tenantId: tenantAId,
          action: 'warehouse.read',
        },
      );
      expect(listedA.items.find((w) => w.id === whAId)).toBeDefined();
    });

    it('creates and lists warehouses correctly applying RLS', async () => {
      const tenantId = randomUUID();
      createdTenantIds.push(tenantId);
      await ownerDb.tenant.create({
        data: {
          id: tenantId,
          slug: `slug-${randomUUID().slice(0, 6)}`,
          name: 'Test Tenant',
          status: 'ACTIVE',
        },
      });

      const sellerUserId = randomUUID();
      createdUserIds.push(sellerUserId);
      await ownerDb.user.create({
        data: {
          id: sellerUserId,
          tenantId,
          email: `seller-${sellerUserId}@example.test`,
          fullName: 'Seller User',
          passwordHash: 'dummy_hash',
          status: 'ACTIVE',
        },
      });

      await ownerDb.userRole.create({
        data: {
          userId: sellerUserId,
          tenantId,
          roleId: sellerOwnerRoleId,
        },
      });

      const warehouseInfo = {
        tenantId: null,
        code: `WH-${randomUUID().slice(0, 6)}`,
        name: 'Main WH',
        address: '123 Test St',
        provinceCode: '01',
        districtCode: '001',
        wardCode: '00001',
        latitude: 10.0,
        longitude: 106.0,
        dailyCapacity: 100,
        contactName: 'Test Contact',
      };

      const created = await repository.create(warehouseInfo, {
        actorScope: 'PLATFORM',
        platformUserId: platformAdminId,
        action: 'warehouse.create',
      });
      createdWarehouseIds.push(created.id);
      expect(created.id).toBeDefined();
      expect(created.tenantId).toBeNull();
      expect(created.code).toBe(warehouseInfo.code);

      // Verify list uses RLS / tenant isolation implicitly through repository
      const listed = await repository.list(
        tenantId,
        { limit: 10 },
        {
          actorScope: 'TENANT',
          sellerUserId,
          tenantId,
          action: 'warehouse.read',
        },
      );
      expect(listed.items.length).toBeGreaterThanOrEqual(1);
      expect(listed.items.find((w) => w.id === created.id)).toBeDefined();
    });
  });

  describe('setStatus (RLS & Outbox)', () => {
    const adminContext = (warehouseId: string): OrcaRlsContext => ({
      actorScope: 'PLATFORM',
      platformUserId: platformAdminId,
      warehouseId,
      action: 'warehouse.update',
    });

    async function createPlatformWarehouse(): Promise<string> {
      const created = await repository.create(
        {
          tenantId: null,
          code: `WH-${randomUUID().slice(0, 6)}`,
          name: 'Status WH',
          address: '1 Status St',
          provinceCode: '01',
          districtCode: '001',
          wardCode: '00001',
          latitude: 10.0,
          longitude: 106.0,
          dailyCapacity: 100,
        },
        {
          actorScope: 'PLATFORM',
          platformUserId: platformAdminId,
          action: 'warehouse.create',
        },
      );
      createdWarehouseIds.push(created.id);
      return created.id;
    }

    async function statusOf(warehouseId: string) {
      const row = await ownerDb.warehouse.findUniqueOrThrow({
        where: { id: warehouseId },
        select: { status: true },
      });
      return row.status;
    }

    function statusEvents(warehouseId: string) {
      return ownerDb.outboxEvent.findMany({
        where: { aggregateId: warehouseId, type: 'warehouse.status_changed' },
      });
    }

    it('lets ORCA Admin change a PLATFORM warehouse status and emits a platform-owned event atomically', async () => {
      const warehouseId = await createPlatformWarehouse();

      const result = await repository.setStatus(
        { tenantId: null, id: warehouseId, status: 'INACTIVE' },
        adminContext(warehouseId),
      );

      expect(result).toMatchObject({ id: warehouseId, status: 'INACTIVE' });
      expect(await statusOf(warehouseId)).toBe('INACTIVE');
      const events = await statusEvents(warehouseId);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        tenantId: null,
        ownerScope: 'PLATFORM',
        warehouseId,
        aggregateType: 'warehouse',
        payload: { beforeStatus: 'ACTIVE', afterStatus: 'INACTIVE' },
      });
    });

    it('does not emit an event when the status is unchanged', async () => {
      const warehouseId = await createPlatformWarehouse();

      await repository.setStatus(
        { tenantId: null, id: warehouseId, status: 'ACTIVE' },
        adminContext(warehouseId),
      );

      expect(await statusEvents(warehouseId)).toHaveLength(0);
    });

    it('denies a Seller Owner and changes neither the status nor the outbox', async () => {
      const warehouseId = await createPlatformWarehouse();
      const tenantId = randomUUID();
      createdTenantIds.push(tenantId);
      const sellerUserId = randomUUID();
      createdUserIds.push(sellerUserId);
      await ownerDb.tenant.create({
        data: {
          id: tenantId,
          slug: `ws-${randomUUID().slice(0, 6)}`,
          name: 'Status Tenant',
          status: 'ACTIVE',
        },
      });
      await ownerDb.user.create({
        data: {
          id: sellerUserId,
          tenantId,
          email: `ws-${sellerUserId}@example.test`,
          fullName: 'Seller Owner',
          passwordHash: 'dummy_hash',
          status: 'ACTIVE',
        },
      });
      await ownerDb.userRole.create({
        data: { userId: sellerUserId, tenantId, roleId: sellerOwnerRoleId },
      });

      await expect(
        repository.setStatus(
          { tenantId: null, id: warehouseId, status: 'INACTIVE' },
          {
            actorScope: 'TENANT',
            sellerUserId,
            tenantId,
            action: 'warehouse.update',
          },
        ),
      ).rejects.toThrow();

      expect(await statusOf(warehouseId)).toBe('ACTIVE');
      expect(await statusEvents(warehouseId)).toHaveLength(0);
    });

    it('denies an assigned Warehouse Manager because warehouse configuration is Admin-only', async () => {
      const warehouseId = await createPlatformWarehouse();
      const assignment = await ownerDb.platformUserWarehouse.create({
        data: { platformUserId: warehouseManagerId, warehouseId },
      });
      createdAssignmentIds.push(assignment.id);

      await expect(
        repository.setStatus(
          { tenantId: null, id: warehouseId, status: 'INACTIVE' },
          {
            actorScope: 'PLATFORM',
            platformUserId: warehouseManagerId,
            warehouseId,
            action: 'warehouse.update',
          },
        ),
      ).rejects.toThrow();

      expect(await statusOf(warehouseId)).toBe('ACTIVE');
      expect(await statusEvents(warehouseId)).toHaveLength(0);
    });

    it('rolls the status change back when the outbox event cannot be written', async () => {
      const warehouseId = await createPlatformWarehouse();
      // Force only the event INSERT to fail; NOT VALID still checks every new row.
      await ownerDb.$executeRawUnsafe(
        `ALTER TABLE outbox_events ADD CONSTRAINT zz_test_reject_warehouse_event
           CHECK (type <> 'warehouse.status_changed') NOT VALID`,
      );
      try {
        await expect(
          repository.setStatus(
            { tenantId: null, id: warehouseId, status: 'INACTIVE' },
            adminContext(warehouseId),
          ),
        ).rejects.toThrow();
      } finally {
        await ownerDb.$executeRawUnsafe(
          'ALTER TABLE outbox_events DROP CONSTRAINT zz_test_reject_warehouse_event',
        );
      }

      expect(await statusOf(warehouseId)).toBe('ACTIVE');
      expect(await statusEvents(warehouseId)).toHaveLength(0);
    });
  });
});
