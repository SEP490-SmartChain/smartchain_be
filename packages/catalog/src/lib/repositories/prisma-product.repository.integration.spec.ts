import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaClient, TenantStatus } from '@prisma/client';
import { PrismaService } from '@smartchain/db';

import { PrismaProductRepository } from './prisma-product.repository';

function requiredTestUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test')) {
    throw new Error(`${name} must point to a dedicated *_test database`);
  }
  return value;
}

const hasDbEnv = Boolean(
  process.env['CATALOG_TEST_OWNER_URL'] && process.env['CATALOG_TEST_APP_URL'],
);

const describeIntegration = hasDbEnv ? describe : describe.skip;

describeIntegration('PrismaProductRepository with real PostgreSQL RLS', () => {
  let ownerDb: PrismaClient;
  let appDb: PrismaService;
  let repository: PrismaProductRepository;

  const tenantAId = randomUUID();
  const tenantBId = randomUUID();
  const productAId = randomUUID();
  const productBId = randomUUID();

  beforeAll(async () => {
    ownerDb = new PrismaClient({
      datasources: { db: { url: requiredTestUrl('CATALOG_TEST_OWNER_URL') } },
    });
    appDb = new PrismaService({
      datasources: { db: { url: requiredTestUrl('CATALOG_TEST_APP_URL') } },
    });
    repository = new PrismaProductRepository(appDb);

    await ownerDb.tenant.createMany({
      data: [
        {
          id: tenantAId,
          name: 'RLS Tenant Alpha',
          slug: `alpha-${tenantAId}`,
          status: TenantStatus.ACTIVE,
        },
        {
          id: tenantBId,
          name: 'RLS Tenant Beta',
          slug: `beta-${tenantBId}`,
          status: TenantStatus.ACTIVE,
        },
      ],
    });

    await ownerDb.product.createMany({
      data: [
        {
          id: productAId,
          tenantId: tenantAId,
          sku: 'ALPHA-SKU',
          name: 'Alpha Product',
          weightG: 500,
          lengthCm: '10.00',
          widthCm: '5.00',
          heightCm: '3.00',
          declaredValue: '100000.00',
        },
        {
          id: productBId,
          tenantId: tenantBId,
          sku: 'BETA-SKU',
          name: 'Beta Product',
          weightG: 700,
          lengthCm: '12.00',
          widthCm: '6.00',
          heightCm: '4.00',
          declaredValue: '200000.00',
        },
      ],
    });
  });

  afterAll(async () => {
    if (ownerDb) {
      await ownerDb.product.deleteMany({
        where: { tenantId: { in: [tenantAId, tenantBId] } },
      });
      await ownerDb.tenant.deleteMany({
        where: { id: { in: [tenantAId, tenantBId] } },
      });
      await ownerDb.$disconnect();
    }
    if (appDb) {
      await appDb.$disconnect();
    }
  });

  it("returns only the requesting tenant's products under FORCE RLS", async () => {
    const pageA = await repository.list(tenantAId, { limit: 20 });
    expect(pageA.items).toHaveLength(1);
    expect(pageA.items[0]?.sku).toBe('ALPHA-SKU');

    const pageB = await repository.list(tenantBId, { limit: 20 });
    expect(pageB.items).toHaveLength(1);
    expect(pageB.items[0]?.sku).toBe('BETA-SKU');
  });

  it("cannot see another tenant's product even when searching by its exact SKU", async () => {
    const result = await repository.list(tenantAId, {
      limit: 20,
      search: 'BETA-SKU',
    });
    expect(result.items).toHaveLength(0);
  });
});
