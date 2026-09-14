import type { AuthPrincipal } from '@smartchain/iam';

import type { Product, ProductPage } from '../domain/product.types';
import { ProductRepository } from '../repositories/product.repository';
import { CatalogService } from './catalog.service';

const admin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  roles: ['TENANT_ADMIN'],
  permissions: [],
};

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
  it('lists only the authenticated tenant with the requested filters', async () => {
    const h = harness();
    const page: ProductPage = {
      items: [product],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    };
    h.repository.list.mockResolvedValue(page);

    await expect(
      h.service.listProducts(admin, { limit: 20, search: 'sku' }),
    ).resolves.toEqual(page);
    expect(h.repository.list).toHaveBeenCalledWith(admin.tenantId, {
      limit: 20,
      search: 'sku',
    });
  });

  it('rejects platform identities without querying tenant data', () => {
    const h = harness();
    const platformAdmin: AuthPrincipal = {
      ...admin,
      tenantId: null,
      roles: ['SUPER_ADMIN'],
    };

    expect(() => h.service.listProducts(platformAdmin, { limit: 20 })).toThrow(
      expect.objectContaining({ code: 'AUTH.FORBIDDEN' }),
    );
    expect(h.repository.list).not.toHaveBeenCalled();
  });
});
