import type { Product, ProductPage } from '../domain/product.types';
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
};

function harness() {
  const repository: jest.Mocked<ProductRepository> = {
    list: jest.fn(),
  };
  return {
    repository,
    service: new CatalogService(repository),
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
