import type {
  Product,
  ProductPage,
  ProductSyncItem,
} from '../domain/product.types';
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
