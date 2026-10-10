import { Prisma } from '@prisma/client';
import type { PrismaService } from '@smartchain/db';

import { PrismaProductRepository } from './prisma-product.repository';

const tenantId = '00000000-0000-4000-8000-000000000001';
const otherTenantId = '00000000-0000-4000-8000-000000000099';
const createdAt = new Date('2026-09-01T02:00:00.000Z');
const updatedAt = new Date('2026-09-02T02:00:00.000Z');
const productId = '00000000-0000-4000-8000-000000000010';

function productRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000010',
    tenantId,
    sku: 'SKU-001',
    name: 'Sample Product',
    weightG: 500,
    lengthCm: new Prisma.Decimal('10.50'),
    widthCm: new Prisma.Decimal('5.25'),
    heightCm: new Prisma.Decimal('3.00'),
    barcode: '001234',
    declaredCostVnd: new Prisma.Decimal('99999999999999999999'),
    declaredValue: new Prisma.Decimal('120000.00'),
    isActive: true,
    createdAt,
    updatedAt,
    ...overrides,
  };
}

function harness() {
  const tx = {
    product: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  const withTenant = jest.fn(
    async (
      _tenantId: string,
      operation: (transaction: unknown) => Promise<unknown>,
    ) => operation(tx),
  );
  const db = { withTenant } as unknown as PrismaService;

  return {
    tx,
    withTenant,
    repository: new PrismaProductRepository(db),
  };
}

describe('PrismaProductRepository.list', () => {
  it('scopes the query to the authenticated tenant and excludes soft-deleted rows', async () => {
    const h = harness();
    h.tx.product.findMany.mockResolvedValue([productRow()]);

    await h.repository.list(tenantId, { limit: 20 });

    expect(h.withTenant).toHaveBeenCalledWith(tenantId, expect.any(Function));
    expect(h.tx.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId, deletedAt: null },
      }),
    );
  });

  it('never returns rows scoped to a different tenant', async () => {
    const h = harness();
    h.tx.product.findMany.mockResolvedValue([]);

    const result = await h.repository.list(otherTenantId, { limit: 20 });

    expect(h.withTenant).toHaveBeenCalledWith(
      otherTenantId,
      expect.any(Function),
    );
    expect(h.tx.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: otherTenantId, deletedAt: null },
      }),
    );
    expect(result.items).toHaveLength(0);
  });

  it('filters by search term across sku and name case-insensitively', async () => {
    const h = harness();

    await h.repository.list(tenantId, { limit: 20, search: 'sku-001' });

    expect(h.tx.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId,
          deletedAt: null,
          OR: [
            { sku: { contains: 'sku-001', mode: 'insensitive' } },
            { name: { contains: 'sku-001', mode: 'insensitive' } },
          ],
        },
      }),
    );
  });

  it('filters by active status when provided', async () => {
    const h = harness();

    await h.repository.list(tenantId, { limit: 20, isActive: false });

    expect(h.tx.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId, deletedAt: null, isActive: false },
      }),
    );
  });

  it('requests one extra row using cursor pagination and reports hasNext/nextCursor', async () => {
    const h = harness();
    const rows = [productRow({ id: 'row-1' }), productRow({ id: 'row-2' })];
    h.tx.product.findMany.mockResolvedValue(rows);

    const result = await h.repository.list(tenantId, {
      limit: 1,
      cursor: 'row-0',
    });

    expect(h.tx.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: { id: 'asc' },
        cursor: { id: 'row-0' },
        skip: 1,
        take: 2,
      }),
    );
    expect(result.items).toHaveLength(1);
    expect(result.pagination).toEqual({
      limit: 1,
      hasNext: true,
      nextCursor: 'row-1',
    });
  });

  it('reports no next page when fewer rows than the limit are returned', async () => {
    const h = harness();
    h.tx.product.findMany.mockResolvedValue([productRow()]);

    const result = await h.repository.list(tenantId, { limit: 20 });

    expect(result.pagination).toEqual({
      limit: 20,
      hasNext: false,
      nextCursor: null,
    });
  });

  it('maps decimal and numeric fields to a stable JSON-safe shape', async () => {
    const h = harness();
    h.tx.product.findMany.mockResolvedValue([productRow()]);

    const result = await h.repository.list(tenantId, { limit: 20 });

    expect(result.items[0]).toEqual({
      id: '00000000-0000-4000-8000-000000000010',
      sku: 'SKU-001',
      name: 'Sample Product',
      weightG: 500,
      lengthCm: '10.5',
      widthCm: '5.25',
      heightCm: '3',
      barcode: '001234',
      declaredCostVnd: '99999999999999999999',
      declaredValue: '120000',
      isActive: true,
      createdAt,
      updatedAt,
    });
  });
});

describe('PrismaProductRepository.update', () => {
  const changes = {
    name: 'Sample Product v2',
    weightG: 750,
    lengthCm: 20.5,
    widthCm: 10,
    heightCm: 8.25,
    declaredValue: 150000,
    isActive: true,
  };
  const update = { id: productId, expectedUpdatedAt: updatedAt, changes };

  it('updates only the live row of the tenant whose updatedAt matches the token', async () => {
    const h = harness();
    const newUpdatedAt = new Date('2026-09-03T02:00:00.000Z');
    h.tx.product.updateMany.mockResolvedValue({ count: 1 });
    h.tx.product.findFirst.mockResolvedValue(
      productRow({
        name: 'Sample Product v2',
        weightG: 750,
        lengthCm: new Prisma.Decimal('20.50'),
        isActive: true,
        updatedAt: newUpdatedAt,
      }),
    );

    const result = await h.repository.update(tenantId, update);

    expect(h.withTenant).toHaveBeenCalledWith(tenantId, expect.any(Function));
    expect(h.tx.product.updateMany).toHaveBeenCalledWith({
      where: {
        id: productId,
        tenantId,
        deletedAt: null,
        updatedAt: {
          gte: updatedAt,
          lt: new Date(updatedAt.getTime() + 1),
        },
      },
      data: changes,
    });
    expect(result).toEqual({
      status: 'UPDATED',
      product: expect.objectContaining({
        id: productId,
        sku: 'SKU-001',
        weightG: 750,
        lengthCm: '20.5',
        isActive: true,
        updatedAt: newUpdatedAt,
      }),
    });
  });

  it('returns NOT_FOUND when the product does not exist for the tenant', async () => {
    const h = harness();
    h.tx.product.updateMany.mockResolvedValue({ count: 0 });
    h.tx.product.findFirst.mockResolvedValue(null);

    const result = await h.repository.update(otherTenantId, update);

    expect(h.tx.product.findFirst).toHaveBeenCalledWith({
      where: { id: productId, tenantId: otherTenantId, deletedAt: null },
    });
    expect(result).toEqual({ status: 'NOT_FOUND' });
  });

  it('returns STALE when the product exists but the token no longer matches', async () => {
    const h = harness();
    h.tx.product.updateMany.mockResolvedValue({ count: 0 });
    h.tx.product.findFirst.mockResolvedValue(productRow());

    const result = await h.repository.update(tenantId, update);

    expect(result).toEqual({ status: 'STALE' });
  });
  it('requires controlled deactivation instead of generic PATCH for an active SKU', async () => {
    const h = harness();
    h.tx.product.findFirst.mockResolvedValue(productRow());
    await expect(
      h.repository.update(tenantId, {
        ...update,
        changes: { ...changes, isActive: false },
      }),
    ).rejects.toMatchObject({ code: 'CATALOG.DEACTIVATION_REQUIRED' });
    expect(h.tx.product.updateMany).not.toHaveBeenCalled();
  });
});
