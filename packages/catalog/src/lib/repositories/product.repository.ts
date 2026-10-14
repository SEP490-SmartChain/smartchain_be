import type { OrcaDatabaseContext } from '@smartchain/db';
import type { DeactivateProductDto } from '../dto/deactivate-product.dto';
import type {
  ProductOutstandingWork,
  ProductDeactivationResult,
  ProductListFilter,
  ProductPage,
  ProductSyncItem,
  ProductSyncItemResult,
  ProductUpdate,
  ProductUpdateResult,
  CreateProductInput,
  ProductCreateResult,
  ProductLotConfiguration,
} from '../domain/product.types';

export abstract class ProductRepository {
  abstract orderOptions(
    context: OrcaDatabaseContext,
  ): Promise<readonly { sku: string; name: string }[]>;
  abstract resolveSkus(
    context: OrcaDatabaseContext,
    skus: readonly string[],
  ): Promise<readonly { id: string; sku: string }[]>;
  abstract outstanding(
    context: OrcaDatabaseContext,
    id: string,
  ): Promise<ProductOutstandingWork | null>;
  abstract deactivate(
    context: OrcaDatabaseContext,
    id: string,
    dto: DeactivateProductDto,
  ): Promise<ProductDeactivationResult | null>;
  abstract create(
    tenantId: string,
    input: CreateProductInput,
  ): Promise<ProductCreateResult>;
  abstract configure(
    tenantId: string,
    id: string,
    expectedUpdatedAt: Date,
    configuration: ProductLotConfiguration,
  ): Promise<ProductUpdateResult>;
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
