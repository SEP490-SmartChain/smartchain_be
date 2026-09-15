import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DbModule, PrismaService } from '@smartchain/db';
import { randomUUID } from 'node:crypto';

import { PrismaWarehouseRepository } from './prisma-warehouse.repository';

jest.setTimeout(30000);

describe('PrismaWarehouseRepository (Integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let repository: PrismaWarehouseRepository;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [DbModule],
      providers: [PrismaWarehouseRepository],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    repository = app.get(PrismaWarehouseRepository);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  describe('Warehouse RLS and Basic operations', () => {
    it('enforces cross-tenant RLS isolation', async () => {
      const tenantAId = randomUUID();
      const tenantBId = randomUUID();

      await prisma.tenant.createMany({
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

      const createdA = await repository.create({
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
      });

      const listedB = await repository.list(tenantBId, { limit: 10 });
      expect(listedB.items.find((w) => w.id === createdA.id)).toBeUndefined();
    });

    it('creates and lists warehouses correctly applying RLS', async () => {
      const tenantId = randomUUID();
      await prisma.tenant.create({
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

      const created = await repository.create(warehouseInfo);
      expect(created.id).toBeDefined();
      expect(created.tenantId).toBe(tenantId);
      expect(created.code).toBe(warehouseInfo.code);

      // Verify list uses RLS / tenant isolation implicitly through repository
      const listed = await repository.list(tenantId, { limit: 10 });
      expect(listed.items.length).toBeGreaterThanOrEqual(1);
      expect(listed.items.find((w) => w.id === created.id)).toBeDefined();
    });
  });
});
