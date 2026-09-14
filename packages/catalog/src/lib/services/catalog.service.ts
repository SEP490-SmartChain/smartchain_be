import { Injectable } from '@nestjs/common';

import type { AuthPrincipal } from '@smartchain/iam';
import { ApplicationError } from '@smartchain/shared';

import type { ProductListFilter, ProductPage } from '../domain/product.types';
import { ProductRepository } from '../repositories/product.repository';

@Injectable()
export class CatalogService {
  constructor(private readonly products: ProductRepository) {}

  listProducts(
    actor: AuthPrincipal,
    filter: ProductListFilter,
  ): Promise<ProductPage> {
    return this.products.list(this.tenantId(actor), filter);
  }

  private tenantId(actor: AuthPrincipal): string {
    if (actor.tenantId === null) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'A tenant workspace is required.',
        messageKey: 'common.forbidden',
      });
    }
    return actor.tenantId;
  }
}
