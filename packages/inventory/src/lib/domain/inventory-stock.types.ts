import type { CursorPaginatedData } from '@smartchain/shared';

/** Một dòng tồn kho SKU × kho của màn "View Global Inventory" (SRS §3.10.1). */
export interface InventoryStockLevel {
  readonly id: string;
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  /** Tồn vật lý — chính là "Total On-Hand" = available + reserved. */
  readonly onHandQty: number;
  readonly reservedQty: number;
  readonly availableQty: number;
  /** `inventory_stocks.updated_at`: lần gần nhất dòng tồn thay đổi. */
  readonly lastSyncedAt: Date;
}

export type InventoryStockPage = CursorPaginatedData<InventoryStockLevel>;

export interface InventoryStockListFilter {
  readonly limit: number;
  readonly cursor?: string;
  readonly search?: string;
  readonly warehouseId?: string;
}

export interface InventoryStockSummary {
  readonly totalSkus: number;
  readonly availableUnits: number;
}
