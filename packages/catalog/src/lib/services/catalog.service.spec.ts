import type {
  Product,
  ProductPage,
  ProductSyncItem,
} from '../domain/product.types';
import { plainToInstance } from 'class-transformer';
import {
  CreateProductDto,
  ConfigureProductDto,
} from '../dto/create-product.dto';

import type { UpdateProductDto } from '../dto/update-product.dto';
import { ProductSyncRateLimiter } from '../ports/product-sync-rate-limiter.port';
import { ProductRepository } from '../repositories/product.repository';
import { CatalogService } from './catalog.service';

const tenantId = '00000000-0000-4000-8000-000000000002';

const product: Product = {
  id: '00000000-0000-4000-8000-000000000010',
  sku: 'SKU-001',
  name: 'Sample Product',
  weightG: 500,
  lengthCm: '10.5',
  widthCm: '5.25',
  heightCm: '3',
  declaredValue: '120000',
  isActive: true,
  createdAt: new Date('2026-09-01T02:00:00.000Z'),
  updatedAt: new Date('2026-09-02T02:00:00.000Z'),
};

function updateDto(
  overrides: Partial<UpdateProductDto> = {},
): UpdateProductDto {
  return {
    name: 'Sample Product v2',
    weightG: 750,
    lengthCm: 20.5,
    widthCm: 10,
    heightCm: 8.25,
    declaredValue: 150000,
    isActive: false,
    expectedUpdatedAt: new Date('2026-09-02T02:00:00.000Z'),
    ...overrides,
  };
}

function harness() {
  const repository: jest.Mocked<ProductRepository> = {
    resolveSkus: jest.fn(),
    orderOptions: jest.fn(),
    outstanding: jest.fn(),
    deactivate: jest.fn(),
    create: jest.fn(),
    configure: jest.fn(),
    list: jest.fn(),
    update: jest.fn(),
    syncBatch: jest.fn(),
  };
  const syncRateLimiter: jest.Mocked<ProductSyncRateLimiter> = {
    consume: jest
      .fn()
      .mockResolvedValue({ isAllowed: true, retryAfterSeconds: 60 }),
  };
  return {
    repository,
    syncRateLimiter,
    service: new CatalogService(repository, syncRateLimiter),
  };
}

describe('CatalogService.listProducts', () => {
  it('delegates to the repository scoped to the given tenant and filters', async () => {
    const h = harness();
    const page: ProductPage = {
      items: [product],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    };
    h.repository.list.mockResolvedValue(page);

    await expect(
      h.service.listProducts(tenantId, { limit: 20, search: 'sku' }),
    ).resolves.toEqual(page);
    expect(h.repository.list).toHaveBeenCalledWith(tenantId, {
      limit: 20,
      search: 'sku',
    });
  });
});

describe('CatalogService.updateProduct', () => {
  it('returns the updated product when the concurrency token matches', async () => {
    const h = harness();
    const updated: Product = { ...product, weightG: 750 };
    h.repository.update.mockResolvedValue({
      status: 'UPDATED',
      product: updated,
    });

    await expect(
      h.service.updateProduct(tenantId, product.id, updateDto()),
    ).resolves.toEqual(updated);
    expect(h.repository.update).toHaveBeenCalledWith(tenantId, {
      id: product.id,
      expectedUpdatedAt: new Date('2026-09-02T02:00:00.000Z'),
      changes: {
        name: 'Sample Product v2',
        weightG: 750,
        lengthCm: 20.5,
        widthCm: 10,
        heightCm: 8.25,
        declaredValue: 150000,
        isActive: false,
      },
    });
  });

  it('never forwards the immutable SKU code to the repository', async () => {
    const h = harness();
    h.repository.update.mockResolvedValue({ status: 'UPDATED', product });
    const dtoWithSku = Object.assign(updateDto(), { sku: 'HACKED' });

    await h.service.updateProduct(tenantId, product.id, dtoWithSku);

    const [, update] = h.repository.update.mock.calls[0] ?? [];
    expect(update?.changes).not.toHaveProperty('sku');
  });

  it('rejects with CATALOG.PRODUCT_NOT_FOUND when the product is not in the tenant', async () => {
    const h = harness();
    h.repository.update.mockResolvedValue({ status: 'NOT_FOUND' });

    await expect(
      h.service.updateProduct(tenantId, product.id, updateDto()),
    ).rejects.toMatchObject({
      code: 'CATALOG.PRODUCT_NOT_FOUND',
      category: 'NOT_FOUND',
      retryable: false,
      details: { id: product.id },
    });
  });

  it('rejects with CATALOG.PRODUCT_MODIFIED_CONCURRENTLY when the token is stale', async () => {
    const h = harness();
    h.repository.update.mockResolvedValue({ status: 'STALE' });

    await expect(
      h.service.updateProduct(tenantId, product.id, updateDto()),
    ).rejects.toMatchObject({
      code: 'CATALOG.PRODUCT_MODIFIED_CONCURRENTLY',
      category: 'CONFLICT',
      retryable: false,
      details: { id: product.id },
    });
  });
});

describe('CatalogService.syncProducts', () => {
  const item = (sku: string): ProductSyncItem => ({
    sku,
    name: 'ERP Product',
    weightG: 400,
    lengthCm: 12.5,
    widthCm: 8,
    heightCm: 4.25,
    declaredValue: 250000,
  });

  it('summarises how many SKUs were created, updated and left unchanged', async () => {
    const h = harness();
    const items = [item('SKU-A'), item('SKU-B'), item('SKU-C'), item('SKU-D')];
    const outcomes = [
      { sku: 'SKU-A', id: 'id-a', status: 'CREATED' },
      { sku: 'SKU-B', id: 'id-b', status: 'UNCHANGED' },
      { sku: 'SKU-C', id: 'id-c', status: 'UPDATED' },
      { sku: 'SKU-D', id: 'id-d', status: 'UNCHANGED' },
    ] as const;
    h.repository.syncBatch.mockResolvedValue(outcomes);

    await expect(h.service.syncProducts(tenantId, items)).resolves.toEqual({
      created: 1,
      updated: 1,
      unchanged: 2,
      items: outcomes,
    });
    expect(h.repository.syncBatch).toHaveBeenCalledWith(tenantId, items);
    expect(h.syncRateLimiter.consume).toHaveBeenCalledWith(tenantId);
  });

  it('rejects the call with 429 and Retry-After before touching the catalog once the tenant quota is spent', async () => {
    const h = harness();
    h.syncRateLimiter.consume.mockResolvedValue({
      isAllowed: false,
      retryAfterSeconds: 23,
    });

    await expect(
      h.service.syncProducts(tenantId, [item('SKU-A')]),
    ).rejects.toMatchObject({
      category: 'RATE_LIMIT',
      code: 'CATALOG.SYNC_RATE_LIMITED',
      messageKey: 'catalog.syncRateLimited',
      details: { retryAfter: 23 },
    });
    expect(h.repository.syncBatch).not.toHaveBeenCalled();
  });
});

describe('Sprint 3 seller SKU management', () => {
  const row = {
    sku: 'NEW-SKU',
    name: 'New SKU',
    weightG: 500,
    lengthCm: 10,
    widthCm: 5,
    heightCm: 2,
    declaredValue: 1000,
  };
  const create = (overrides: Record<string, unknown> = {}) =>
    plainToInstance(CreateProductDto, { ...row, ...overrides });
  const configure = (overrides: Record<string, unknown> = {}) =>
    plainToInstance(ConfigureProductDto, {
      trackLot: true,
      trackExpiry: true,
      manufactureRequired: false,
      shelfLifeDays: 90,
      minInboundShelfLifePct: 50,
      minOutboundDays: 7,
      nearExpiryDays: 30,
      expectedUpdatedAt: product.updatedAt,
      ...overrides,
    });
  it('returns the created SKU with defaults when its code is available [UTC-SKU-01]', async () => {
    const h = harness();
    const created = { ...product, sku: row.sku };
    h.repository.create.mockResolvedValue({
      status: 'CREATED',
      product: created,
    });

    const result = await h.service.createProduct(tenantId, create());

    expect(result).toEqual(created);
    expect(h.repository.create).toHaveBeenCalledWith(
      tenantId,
      expect.objectContaining({
        sku: row.sku,
        trackLot: true,
        trackExpiry: false,
        manufactureRequired: false,
        shelfLifeDays: null,
        minInboundShelfLifePct: 50,
        minOutboundDays: 30,
        nearExpiryDays: 30,
      }),
    );
  });
  it('rejects with CATALOG.SKU_ALREADY_EXISTS when an existing code has different data [UTC-SKU-04]', async () => {
    const h = harness();
    h.repository.create.mockResolvedValue({ status: 'DUPLICATE', product });

    await expect(
      h.service.createProduct(tenantId, create()),
    ).rejects.toMatchObject({
      code: 'CATALOG.SKU_ALREADY_EXISTS',
      category: 'CONFLICT',
    });

    expect(h.repository.update).not.toHaveBeenCalled();
    expect(h.repository.syncBatch).not.toHaveBeenCalled();
  });
  it('rejects expiry without lot tracking before persistence', async () => {
    const h = harness();
    await expect(
      h.service.createProduct(
        tenantId,
        create({ trackLot: false, trackExpiry: true }),
      ),
    ).rejects.toMatchObject({ code: 'CATALOG.EXPIRY_REQUIRES_LOT' });
    expect(h.repository.create).not.toHaveBeenCalled();
  });
  it('reports duplicate create without overwriting the existing SKU', async () => {
    const h = harness();
    h.repository.create.mockResolvedValue({ status: 'UNCHANGED', product });
    await expect(
      h.service.createProduct(tenantId, create()),
    ).rejects.toMatchObject({ code: 'CATALOG.SKU_ALREADY_EXISTS' });
  });
  it('validates import rows independently and retains the spreadsheet row numbers', async () => {
    const h = harness();
    h.repository.create.mockResolvedValue({ status: 'CREATED', product });
    const result = await h.service.importProducts(tenantId, [
      row,
      { ...row, sku: 'INVALID', weightG: -1 },
      { ...row, sku: 'INJECT', tenantId: 'other' },
      null,
    ]);
    expect(result).toMatchObject({
      created: 1,
      rejected: 3,
      unchanged: 0,
      items: [
        { row: 2, status: 'CREATED' },
        { row: 3, status: 'INVALID', fields: ['weightG'] },
        { row: 4, status: 'INVALID', fields: ['tenantId'] },
        { row: 5, status: 'INVALID' },
      ],
    });
    expect(h.repository.create).toHaveBeenCalledTimes(1);
    expect(h.repository.create).toHaveBeenCalledWith(
      tenantId,
      expect.objectContaining({
        trackLot: true,
        trackExpiry: false,
        manufactureRequired: false,
        nearExpiryDays: 30,
      }),
    );
  });
  it('rejects every duplicate SKU within the same workbook, including trimmed codes', async () => {
    const h = harness();
    expect(
      await h.service.importProducts(tenantId, [
        row,
        { ...row, sku: ' NEW-SKU ' },
      ]),
    ).toMatchObject({
      rejected: 2,
      items: [{ status: 'DUPLICATE' }, { status: 'DUPLICATE' }],
    });
    expect(h.repository.create).not.toHaveBeenCalled();
  });
  it('counts exact retries as unchanged and never calls the update path', async () => {
    const h = harness();
    h.repository.create.mockResolvedValue({ status: 'UNCHANGED', product });
    expect(await h.service.importProducts(tenantId, [row])).toMatchObject({
      created: 0,
      unchanged: 1,
      rejected: 0,
    });
    expect(h.repository.update).not.toHaveBeenCalled();
    expect(h.repository.syncBatch).not.toHaveBeenCalled();
  });
  it('returns a rejected import row when an existing SKU conflicts [UTC-IMP-05]', async () => {
    const h = harness();
    h.repository.create.mockResolvedValue({ status: 'DUPLICATE', product });

    const result = await h.service.importProducts(tenantId, [row]);

    expect(result).toEqual({
      created: 0,
      unchanged: 0,
      rejected: 1,
      items: [{ row: 2, sku: row.sku, status: 'DUPLICATE', fields: ['sku'] }],
    });
    expect(h.repository.update).not.toHaveBeenCalled();
    expect(h.repository.syncBatch).not.toHaveBeenCalled();
  });
  it('returns updated configuration when the concurrency token matches [UTC-CFG-01]', async () => {
    const h = harness();
    h.repository.configure.mockResolvedValue({ status: 'UPDATED', product });

    const result = await h.service.configureProduct(
      tenantId,
      product.id,
      configure(),
    );

    expect(result).toEqual(product);
    expect(h.repository.configure).toHaveBeenCalledWith(
      tenantId,
      product.id,
      product.updatedAt,
      {
        trackLot: true,
        trackExpiry: true,
        manufactureRequired: false,
        shelfLifeDays: 90,
        minInboundShelfLifePct: 50,
        minOutboundDays: 7,
        nearExpiryDays: 30,
      },
    );
    expect(h.repository.update).not.toHaveBeenCalled();
    expect(h.repository.syncBatch).not.toHaveBeenCalled();
  });
  it('rejects with CATALOG.PRODUCT_NOT_FOUND when configuration targets another seller SKU [UTC-CFG-02]', async () => {
    const h = harness();
    h.repository.configure.mockResolvedValue({ status: 'NOT_FOUND' });

    await expect(
      h.service.configureProduct(tenantId, product.id, configure()),
    ).rejects.toMatchObject({
      code: 'CATALOG.PRODUCT_NOT_FOUND',
      category: 'NOT_FOUND',
      details: { id: product.id },
    });
  });
  it('rejects with CATALOG.EXPIRY_REQUIRES_LOT before changing invalid configuration [UTC-CFG-04]', async () => {
    const h = harness();

    await expect(
      h.service.configureProduct(
        tenantId,
        product.id,
        configure({ trackLot: false }),
      ),
    ).rejects.toMatchObject({ code: 'CATALOG.EXPIRY_REQUIRES_LOT' });

    expect(h.repository.configure).not.toHaveBeenCalled();
    expect(h.repository.update).not.toHaveBeenCalled();
  });
  it('keeps optimistic concurrency and configuration separate from stock', async () => {
    const h = harness();
    h.repository.configure.mockResolvedValue({ status: 'STALE' });
    const dto = plainToInstance(ConfigureProductDto, {
      trackLot: true,
      trackExpiry: true,
      manufactureRequired: false,
      shelfLifeDays: 90,
      minInboundShelfLifePct: 50,
      minOutboundDays: 7,
      nearExpiryDays: 30,
      expectedUpdatedAt: product.updatedAt,
    });
    await expect(
      h.service.configureProduct(tenantId, product.id, dto),
    ).rejects.toMatchObject({ code: 'CATALOG.PRODUCT_MODIFIED_CONCURRENTLY' });
    expect(h.repository.configure).toHaveBeenCalledWith(
      tenantId,
      product.id,
      product.updatedAt,
      expect.objectContaining({ minOutboundDays: 7, nearExpiryDays: 30 }),
    );
  });
});
