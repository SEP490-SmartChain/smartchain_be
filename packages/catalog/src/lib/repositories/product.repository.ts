import type {
  ProductListFilter,
  ProductPage,
  ProductUpdate,
  ProductUpdateResult,
} from '../domain/product.types';

export abstract class ProductRepository {
  abstract list(
    tenantId: string,
    filter: ProductListFilter,
  ): Promise<ProductPage>;

  abstract update(
    tenantId: string,
    update: ProductUpdate,
  ): Promise<ProductUpdateResult>;
}
