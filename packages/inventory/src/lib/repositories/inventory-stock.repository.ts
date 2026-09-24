import type {
  InventoryStockListFilter,
  InventoryStockPage,
  InventoryStockSummary,
} from '../domain/inventory-stock.types';

export abstract class InventoryStockRepository {
  abstract list(
    tenantId: string,
    filter: InventoryStockListFilter,
  ): Promise<InventoryStockPage>;

  abstract summarize(tenantId: string): Promise<InventoryStockSummary>;
}
