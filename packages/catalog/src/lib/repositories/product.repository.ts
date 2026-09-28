import type {
  ProductListFilter,
  ProductPage,
  ProductSyncItem,
  ProductSyncItemResult,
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

  /**
   * Upsert cả lô theo mã SKU trong một transaction: lỗi ở bất kỳ SKU nào làm
   * rollback toàn bộ. Kết quả trả theo đúng thứ tự `items`.
   */
  abstract syncBatch(
    tenantId: string,
    items: readonly ProductSyncItem[],
  ): Promise<readonly ProductSyncItemResult[]>;
}
