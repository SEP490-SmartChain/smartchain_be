import { Injectable } from '@nestjs/common';

import {
  productModifiedConcurrently,
  productNotFound,
} from '../domain/product.errors';
import type {
  Product,
  ProductListFilter,
  ProductPage,
} from '../domain/product.types';
import type { UpdateProductDto } from '../dto/update-product.dto';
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

  /**
   * SRS Report 3 §3.9.1 (FE-21): cập nhật kích thước, cân nặng, giá trị khai
   * báo và trạng thái SKU. Mã SKU bất biến. Dữ liệu mới là cơ sở cho các lần
   * tính cước nội bộ tiếp theo; hiện chưa có cache rating SKU nào cần xoá.
   */
  async updateProduct(
    tenantId: string,
    id: string,
    dto: UpdateProductDto,
  ): Promise<Product> {
    const result = await this.products.update(tenantId, {
      id,
      expectedUpdatedAt: new Date(dto.expectedUpdatedAt),
      changes: {
        name: dto.name,
        weightG: dto.weightG,
        lengthCm: dto.lengthCm,
        widthCm: dto.widthCm,
        heightCm: dto.heightCm,
        declaredValue: dto.declaredValue,
        isActive: dto.isActive,
      },
    });

    switch (result.status) {
      case 'UPDATED':
        return result.product;
      case 'NOT_FOUND':
        throw productNotFound(id);
      case 'STALE':
        throw productModifiedConcurrently(id);
      default: {
        const unreachable: never = result;
        throw new Error(
          `Unhandled product update result: ${String(unreachable)}`,
        );
      }
    }
  }
}
