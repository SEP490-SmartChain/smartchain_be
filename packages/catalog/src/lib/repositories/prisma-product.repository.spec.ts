import { Prisma } from '@prisma/client';
import type { PrismaService } from '@smartchain/db';

import { PrismaProductRepository } from './prisma-product.repository';

const tenantId = '00000000-0000-4000-8000-000000000001';
const otherTenantId = '00000000-0000-4000-8000-000000000099';
const createdAt = new Date('2026-09-01T02:00:00.000Z');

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
    declaredValue: new Prisma.Decimal('120000.00'),
    isActive: true,
    createdAt,
    ...overrides,
  };
}

function harness() {
  const tx = {
    product: {
      findMany: jest.fn().mockResolvedValue([]),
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
      declaredValue: '120000',
      isActive: true,
      createdAt,
    });
  });
});
