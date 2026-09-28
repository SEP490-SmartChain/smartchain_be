import { Injectable } from '@nestjs/common';

import {
  productModifiedConcurrently,
  productNotFound,
  productSyncRateLimited,
} from '../domain/product.errors';
import type {
  Product,
  ProductListFilter,
  ProductPage,
  ProductSyncItem,
  ProductSyncResult,
  ProductSyncStatus,
} from '../domain/product.types';
import type { UpdateProductDto } from '../dto/update-product.dto';
import { ProductSyncRateLimiter } from '../ports/product-sync-rate-limiter.port';
import { ProductRepository } from '../repositories/product.repository';

@Injectable()
export class CatalogService {
  constructor(
    private readonly products: ProductRepository,
    private readonly syncRateLimiter: ProductSyncRateLimiter,
  ) {}

  listProducts(
    tenantId: string,
    filter: ProductListFilter,
  ): Promise<ProductPage> {
    return this.products.list(tenantId, filter);
  }

  /**
   * FE-23 Sync SKU Catalog: Sales Channel System upsert một lô SKU theo mã.
   * ERP là nguồn dữ liệu gốc nên ghi sau thắng, không kiểm tra `updatedAt`.
   * Hạn mức theo tenant được trừ trước transaction để ERP gọi lặp không làm nghẽn DB.
   */
  async syncProducts(
    tenantId: string,
    items: readonly ProductSyncItem[],
  ): Promise<ProductSyncResult> {
    const quota = await this.syncRateLimiter.consume(tenantId);
    if (!quota.isAllowed) {
      throw productSyncRateLimited(quota.retryAfterSeconds);
    }

    const outcomes = await this.products.syncBatch(tenantId, items);
    const count = (status: ProductSyncStatus) =>
      outcomes.filter((outcome) => outcome.status === status).length;
    return {
      created: count('CREATED'),
      updated: count('UPDATED'),
      unchanged: count('UNCHANGED'),
      items: outcomes,
    };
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
      expectedUpdatedAt: dto.expectedUpdatedAt,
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
