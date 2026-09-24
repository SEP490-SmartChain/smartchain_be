import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaClient, TenantStatus, type Prisma } from '@prisma/client';
import { PrismaService } from '@smartchain/db';

import type { ProductSyncItem } from '../domain/product.types';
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

  describe('syncBatch', () => {
    const tenantCId = randomUUID();
    const pastUpdatedAt = new Date('2026-01-01T00:00:00.000Z');

    const uniqueSku = (label: string) =>
      `ERP-${label}-${randomUUID().slice(0, 8)}`;
    const erpItem = (
      sku: string,
      overrides: Partial<ProductSyncItem> = {},
    ): ProductSyncItem => ({
      sku,
      name: 'ERP Product',
      weightG: 400,
      lengthCm: 12.5,
      widthCm: 8,
      heightCm: 4.25,
      declaredValue: 250000,
      ...overrides,
    });
    const seed = (
      sku: string,
      overrides: Partial<Prisma.ProductUncheckedCreateInput> = {},
    ) =>
      ownerDb.product.create({
        data: {
          tenantId: tenantCId,
          sku,
          name: 'ERP Product',
          weightG: 400,
          lengthCm: '12.50',
          widthCm: '8.00',
          heightCm: '4.25',
          declaredValue: '250000.00',
          updatedAt: pastUpdatedAt,
          ...overrides,
        },
      });

    beforeAll(async () => {
      await ownerDb.tenant.create({
        data: {
          id: tenantCId,
          name: 'RLS Tenant Gamma',
          slug: `gamma-${tenantCId}`,
          status: TenantStatus.ACTIVE,
        },
      });
    });

    afterAll(async () => {
      await ownerDb.product.deleteMany({ where: { tenantId: tenantCId } });
      await ownerDb.tenant.deleteMany({ where: { id: tenantCId } });
    });

    it('creates an unseen SKU with database defaults for flags the ERP did not send', async () => {
      const sku = uniqueSku('NEW');

      const [result] = await repository.syncBatch(tenantCId, [
        erpItem(sku, { containsBattery: true }),
      ]);

      expect(result).toMatchObject({ sku, status: 'CREATED' });
      const stored = await ownerDb.product.findUniqueOrThrow({
        where: { id: result?.id },
      });
      expect(stored).toMatchObject({
        tenantId: tenantCId,
        sku,
        name: 'ERP Product',
        weightG: 400,
        isActive: true,
        isFragile: false,
        containsBattery: true,
        dangerousGoodsCode: null,
        deletedAt: null,
      });
      expect(stored.lengthCm.toString()).toBe('12.5');
      expect(stored.declaredValue.toString()).toBe('250000');
    });

    it('updates changed attributes and keeps flags the ERP did not send', async () => {
      const sku = uniqueSku('UPD');
      const seeded = await seed(sku, { weightG: 100, isFragile: true });

      const [result] = await repository.syncBatch(tenantCId, [erpItem(sku)]);

      expect(result).toEqual({ sku, id: seeded.id, status: 'UPDATED' });
      const stored = await ownerDb.product.findUniqueOrThrow({
        where: { id: seeded.id },
      });
      expect(stored).toMatchObject({ weightG: 400, isFragile: true });
      expect(stored.updatedAt.getTime()).toBeGreaterThan(
        pastUpdatedAt.getTime(),
      );
    });

    it('reports UNCHANGED and keeps updatedAt when the ERP resends identical data', async () => {
      const sku = uniqueSku('SAME');
      const seeded = await seed(sku);

      const [result] = await repository.syncBatch(tenantCId, [erpItem(sku)]);

      expect(result).toEqual({ sku, id: seeded.id, status: 'UNCHANGED' });
      const stored = await ownerDb.product.findUniqueOrThrow({
        where: { id: seeded.id },
      });
      expect(stored.updatedAt).toEqual(pastUpdatedAt);
    });

    it('reports each outcome in the order the ERP sent the SKUs', async () => {
      const unchanged = uniqueSku('C');
      const changed = uniqueSku('B');
      const created = uniqueSku('A');
      await seed(unchanged);
      await seed(changed, { name: 'Outdated' });

      const results = await repository.syncBatch(tenantCId, [
        erpItem(unchanged),
        erpItem(changed),
        erpItem(created),
      ]);

      expect(results.map(({ sku, status }) => [sku, status])).toEqual([
        [unchanged, 'UNCHANGED'],
        [changed, 'UPDATED'],
        [created, 'CREATED'],
      ]);
    });

    it('creates a new row instead of reviving a soft-deleted SKU with the same code', async () => {
      const sku = uniqueSku('DEL');
      const deleted = await seed(sku, {
        weightG: 999,
        deletedAt: new Date('2026-02-01T00:00:00.000Z'),
      });

      const [result] = await repository.syncBatch(tenantCId, [erpItem(sku)]);

      expect(result?.status).toBe('CREATED');
      expect(result?.id).not.toBe(deleted.id);
      const tombstone = await ownerDb.product.findUniqueOrThrow({
        where: { id: deleted.id },
      });
      expect(tombstone).toMatchObject({ weightG: 999 });
      expect(tombstone.deletedAt).not.toBeNull();
    });

    it("creates the SKU in the caller's tenant when another tenant uses the same code", async () => {
      const [result] = await repository.syncBatch(tenantCId, [
        erpItem('BETA-SKU', { weightG: 1 }),
      ]);

      expect(result?.status).toBe('CREATED');
      expect(result?.id).not.toBe(productBId);
      const beta = await ownerDb.product.findUniqueOrThrow({
        where: { id: productBId },
      });
      expect(beta.weightG).toBe(700);
    });

    it('rolls back SKUs already written when a later SKU in the batch fails', async () => {
      const created = uniqueSku('ROLLBACK-NEW');
      const failing = uniqueSku('ROLLBACK-OLD');
      const existing = await seed(failing);

      await expect(
        repository.syncBatch(tenantCId, [
          erpItem(created),
          erpItem(failing, { declaredValue: 10_000_000_000_000 }),
        ]),
      ).rejects.toThrow();

      await expect(
        ownerDb.product.count({ where: { tenantId: tenantCId, sku: created } }),
      ).resolves.toBe(0);
      const untouched = await ownerDb.product.findUniqueOrThrow({
        where: { id: existing.id },
      });
      expect(untouched.declaredValue.toString()).toBe('250000');
    });

    it('creates and then updates a full batch of 100 SKUs in one call each', async () => {
      const run = uniqueSku('FULL');
      const batch = Array.from({ length: 100 }, (_, index) =>
        erpItem(`${run}-${String(index).padStart(3, '0')}`),
      );

      const created = await repository.syncBatch(tenantCId, batch);
      const updated = await repository.syncBatch(
        tenantCId,
        batch.map((item) => ({ ...item, weightG: item.weightG + 1 })),
      );

      expect(created.every((result) => result.status === 'CREATED')).toBe(true);
      expect(updated.every((result) => result.status === 'UPDATED')).toBe(true);
      await expect(
        ownerDb.product.count({
          where: {
            tenantId: tenantCId,
            sku: { startsWith: run },
            weightG: 401,
          },
        }),
      ).resolves.toBe(100);
    });

    it('keeps a single row when two batches create the same new SKU concurrently', async () => {
      const sku = uniqueSku('RACE');

      const [first, second] = await Promise.all([
        repository.syncBatch(tenantCId, [erpItem(sku)]),
        repository.syncBatch(tenantCId, [erpItem(sku, { weightG: 401 })]),
      ]);

      const rows = await ownerDb.product.findMany({
        where: { tenantId: tenantCId, sku, deletedAt: null },
      });
      expect(rows).toHaveLength(1);
      expect([first[0]?.status, second[0]?.status].sort()).toEqual([
        'CREATED',
        'UPDATED',
      ]);
      expect(first[0]?.id).toBe(rows[0]?.id);
      expect(second[0]?.id).toBe(rows[0]?.id);
    });
  });
});
