import { Injectable } from '@nestjs/common';
import type { OrcaRlsContext } from '@smartchain/db';

import type {
  InventoryStockListFilter,
  InventoryStockPage,
  InventoryStockSummary,
} from '../domain/inventory-stock.types';
import { InventoryStockRepository } from '../repositories/inventory-stock.repository';

@Injectable()
export class InventoryService {
  constructor(private readonly stocks: InventoryStockRepository) {}

  /** SRS Report 3 §3.10.1 (FE-22): tồn khả dụng, giữ chỗ và tổng tồn theo SKU × kho. */
  listStockLevels(
    tenantId: string,
    filter: InventoryStockListFilter,
    context: OrcaRlsContext,
  ): Promise<InventoryStockPage> {
    return this.stocks.list(tenantId, filter, context);
  }

  /** KPI của màn Global Inventory: số SKU active và tồn khả dụng của SKU active ở kho ACTIVE. */
  getStockSummary(
    tenantId: string,
    context: OrcaRlsContext,
  ): Promise<InventoryStockSummary> {
    return this.stocks.summarize(tenantId, context);
  }
}
