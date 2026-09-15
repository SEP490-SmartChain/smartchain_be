import { Injectable } from '@nestjs/common';

import type { ProductListFilter, ProductPage } from '../domain/product.types';
import { ProductRepository } from '../repositories/product.repository';

@Injectable()
export class CatalogService {
  constructor(private readonly products: ProductRepository) {}

  listProducts(
    tenantId: string,
    filter: ProductListFilter,
  ): Promise<ProductPage> {
    return this.products.list(tenantId, filter);
  }
}
