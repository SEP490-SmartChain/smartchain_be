import type { OrcaRlsContext } from '@orca/db';

import type {
  InventoryStockListFilter,
  InventoryStockPage,
  InventoryStockSummary,
} from '../domain/inventory-stock.types';

export abstract class InventoryStockRepository {
  abstract list(
    tenantId: string,
    filter: InventoryStockListFilter,
    context: OrcaRlsContext,
  ): Promise<InventoryStockPage>;

  abstract summarize(
    tenantId: string,
    context: OrcaRlsContext,
  ): Promise<InventoryStockSummary>;
}
