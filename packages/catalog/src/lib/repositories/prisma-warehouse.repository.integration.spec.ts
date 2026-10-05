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
  });

  afterAll(async () => {
    // Cleanup
    await ownerDb.warehouse.deleteMany({});
    await ownerDb.tenant.deleteMany({});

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

      const createdA = await repository.create(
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
          sellerUserId: randomUUID(),
          tenantId: tenantAId,
          action: 'warehouse.create',
        },
      );

      const listedB = await repository.list(
        tenantBId,
        { limit: 10 },
        {
          actorScope: 'TENANT',
          sellerUserId: randomUUID(),
          tenantId: tenantBId,
          action: 'warehouse.read',
        },
      );
      expect(listedB.items.find((w) => w.id === createdA.id)).toBeUndefined();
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

      const warehouseInfo = {
        tenantId,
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
        actorScope: 'TENANT',
        sellerUserId: randomUUID(),
        tenantId,
        action: 'warehouse.create',
      });
      expect(created.id).toBeDefined();
      expect(created.tenantId).toBe(tenantId);
      expect(created.code).toBe(warehouseInfo.code);

      // Verify list uses RLS / tenant isolation implicitly through repository
      const listed = await repository.list(
        tenantId,
        { limit: 10 },
        {
          actorScope: 'TENANT',
          sellerUserId: randomUUID(),
          tenantId,
          action: 'warehouse.read',
        },
      );
      expect(listed.items.length).toBeGreaterThanOrEqual(1);
      expect(listed.items.find((w) => w.id === created.id)).toBeDefined();
    });
  });
});
