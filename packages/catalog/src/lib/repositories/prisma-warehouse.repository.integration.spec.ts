import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '@smartchain/db';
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
  let sellerOwnerRoleId: string;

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
  });

  afterAll(async () => {
    // Cleanup
    await ownerDb.warehouse.deleteMany({});
    await ownerDb.userRole.deleteMany({});
    await ownerDb.user.deleteMany({});
    await ownerDb.tenant.deleteMany({});
    await ownerDb.platformUserRole.deleteMany({
      where: { platformUserId: platformAdminId },
    });
    await ownerDb.platformUser.deleteMany({
      where: { id: platformAdminId },
    });

    await ownerDb.$disconnect();
    await appDb.$disconnect();
    await app.close();
  });

  describe('Warehouse RLS and Basic operations', () => {
    it('enforces cross-tenant RLS isolation', async () => {
      const tenantAId = randomUUID();
      const tenantBId = randomUUID();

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
      await ownerDb.tenant.create({
        data: {
          id: tenantId,
          slug: `slug-${randomUUID().slice(0, 6)}`,
          name: 'Test Tenant',
          status: 'ACTIVE',
        },
      });

      const sellerUserId = randomUUID();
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
});
