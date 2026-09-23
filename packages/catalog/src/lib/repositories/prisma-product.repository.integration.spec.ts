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

  describe('update', () => {
    const changes = {
      name: 'Alpha Product v2',
      weightG: 1200,
      lengthCm: 20.5,
      widthCm: 10,
      heightCm: 8.25,
      declaredValue: 150000,
      isActive: true,
    };

    async function currentUpdatedAt(tenantId: string, id: string) {
      const page = await repository.list(tenantId, { limit: 20 });
      const product = page.items.find((item) => item.id === id);
      if (!product) throw new Error(`Product ${id} is not visible`);
      return product.updatedAt;
    }

    it('persists the new dimensions when the concurrency token matches', async () => {
      const expectedUpdatedAt = await currentUpdatedAt(tenantAId, productAId);

      const result = await repository.update(tenantAId, {
        id: productAId,
        expectedUpdatedAt,
        changes,
      });

      expect(result).toMatchObject({
        status: 'UPDATED',
        product: {
          sku: 'ALPHA-SKU',
          weightG: 1200,
          lengthCm: '20.5',
          widthCm: '10',
          heightCm: '8.25',
          declaredValue: '150000',
        },
      });
      const stored = await ownerDb.product.findUniqueOrThrow({
        where: { id: productAId },
      });
      expect(stored.weightG).toBe(1200);
      expect(stored.lengthCm.toString()).toBe('20.5');
    });

    it('returns STALE and keeps the row unchanged when the token is outdated', async () => {
      const staleToken = new Date('2000-01-01T00:00:00.000Z');
      const before = await ownerDb.product.findUniqueOrThrow({
        where: { id: productAId },
      });

      const result = await repository.update(tenantAId, {
        id: productAId,
        expectedUpdatedAt: staleToken,
        changes: { ...changes, weightG: 9999 },
      });

      expect(result).toEqual({ status: 'STALE' });
      const after = await ownerDb.product.findUniqueOrThrow({
        where: { id: productAId },
      });
      expect(after.weightG).toBe(before.weightG);
    });

    it("cannot update another tenant's product under FORCE RLS", async () => {
      const betaToken = await currentUpdatedAt(tenantBId, productBId);

      const result = await repository.update(tenantAId, {
        id: productBId,
        expectedUpdatedAt: betaToken,
        changes: { ...changes, weightG: 9999 },
      });

      expect(result).toEqual({ status: 'NOT_FOUND' });
      const beta = await ownerDb.product.findUniqueOrThrow({
        where: { id: productBId },
      });
      expect(beta.weightG).toBe(700);
    });

    it('matches a token read from a row whose updated_at has microsecond precision', async () => {
      await ownerDb.$executeRaw`
        UPDATE products
        SET updated_at = '2026-09-02T02:00:00.123456+00'::timestamptz
        WHERE id = ${productAId}::uuid`;
      const expectedUpdatedAt = await currentUpdatedAt(tenantAId, productAId);

      const result = await repository.update(tenantAId, {
        id: productAId,
        expectedUpdatedAt,
        changes,
      });

      expect(expectedUpdatedAt.toISOString()).toBe('2026-09-02T02:00:00.123Z');
      expect(result.status).toBe('UPDATED');
    });
  });
});
