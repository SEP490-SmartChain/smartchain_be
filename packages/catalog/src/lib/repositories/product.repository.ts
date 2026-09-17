import type { ProductListFilter, ProductPage } from '../domain/product.types';

export abstract class ProductRepository {
  abstract list(
    tenantId: string,
    filter: ProductListFilter,
  ): Promise<ProductPage>;
}
