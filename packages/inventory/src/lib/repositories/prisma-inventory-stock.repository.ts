import { Injectable } from '@nestjs/common';
import { WarehouseStatus, type Prisma } from '@prisma/client';

import { type OrcaRlsContext, PrismaService } from '@smartchain/db';

import type {
  InventoryStockLevel,
  InventoryStockListFilter,
  InventoryStockPage,
  InventoryStockSummary,
} from '../domain/inventory-stock.types';
import { InventoryStockRepository } from './inventory-stock.repository';

const STOCK_LEVEL_SELECT = {
  id: true,
  productId: true,
  warehouseId: true,
  onHandQty: true,
  reservedQty: true,
  availableQty: true,
  updatedAt: true,
  product: { select: { sku: true, name: true } },
  warehouse: { select: { code: true, name: true } },
} satisfies Prisma.InventoryStockSelect;

type StockLevelRecord = Prisma.InventoryStockGetPayload<{
  select: typeof STOCK_LEVEL_SELECT;
}>;

/**
 * `contains` của Prisma dựng `ILIKE '%<giá trị>%'` mà không escape ký tự đại
 * diện, nên `%`/`_` người dùng gõ sẽ khớp mọi thứ. Escape bằng `\` — ký tự
 * escape mặc định của LIKE trong PostgreSQL — để tìm đúng chuỗi đã nhập.
 */
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * Read model của màn "View Global Inventory" (SRS Report 3 §3.10.1): SRS mô tả
 * truy vấn `inventory JOIN warehouses và skus`, và Nx cho phép `inventory` phụ
 * thuộc `catalog`. Repository này chỉ ĐỌC `sku/name` của `products` và
 * `code/name` của `warehouses` qua quan hệ Prisma để tìm kiếm và phân trang
 * trên cùng một truy vấn — ngoại lệ read model theo CODE-CONVENTIONS §3; mọi
 * thao tác ghi dữ liệu catalog vẫn đi qua package `catalog`.
 */
@Injectable()
export class PrismaInventoryStockRepository extends InventoryStockRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override async list(
    tenantId: string,
    filter: InventoryStockListFilter,
    context: OrcaRlsContext,
  ): Promise<InventoryStockPage> {
    const run = async (tx: Prisma.TransactionClient) => {
      const records = await tx.inventoryStock.findMany({
        where: this.listWhere(tenantId, filter),
        select: STOCK_LEVEL_SELECT,
        orderBy: { id: 'asc' },
        ...(filter.cursor === undefined
          ? {}
          : { cursor: { id: filter.cursor }, skip: 1 }),
        take: filter.limit + 1,
      });
      const hasNext = records.length > filter.limit;
      const page = records.slice(0, filter.limit);

      return {
        items: page.map((record) => this.toStockLevel(record)),
        pagination: {
          limit: filter.limit,
          hasNext,
          nextCursor: hasNext ? (page.at(-1)?.id ?? null) : null,
        },
      };
    };

    return this.db.withOrcaContext(context, run);
  }

  override async summarize(
    tenantId: string,
    context: OrcaRlsContext,
  ): Promise<InventoryStockSummary> {
    const run = async (tx: Prisma.TransactionClient) => {
      const totalSkus = await tx.product.count({
        where: { tenantId, deletedAt: null, isActive: true },
      });
      // SRS §3.10.1: "unreserved units ready for allocation" — chỉ SKU còn bán
      // (db.md §19: `is_active = false` là ngừng bán) tại kho ACTIVE (BR-07),
      // cùng tập SKU với `totalSkus` để hai KPI nhất quán.
      const available = await tx.inventoryStock.aggregate({
        where: {
          tenantId,
          product: { deletedAt: null, isActive: true },
          warehouse: { deletedAt: null, status: WarehouseStatus.ACTIVE },
        },
        _sum: { availableQty: true },
      });

      return {
        totalSkus,
        availableUnits: available._sum.availableQty ?? 0,
      };
    };

    return this.db.withOrcaContext(context, run);
  }

  private listWhere(
    tenantId: string,
    filter: InventoryStockListFilter,
  ): Prisma.InventoryStockWhereInput {
    const search =
      filter.search === undefined || filter.search.length === 0
        ? undefined
        : escapeLikePattern(filter.search);

    return {
      tenantId,
      ...(filter.warehouseId === undefined
        ? {}
        : { warehouseId: filter.warehouseId }),
      warehouse: { deletedAt: null },
      product: {
        deletedAt: null,
        ...(search === undefined
          ? {}
          : {
              OR: [
                { sku: { contains: search, mode: 'insensitive' } },
                { name: { contains: search, mode: 'insensitive' } },
              ],
            }),
      },
    };
  }

  private toStockLevel(record: StockLevelRecord): InventoryStockLevel {
    return {
      id: record.id,
      productId: record.productId,
      sku: record.product.sku,
      productName: record.product.name,
      warehouseId: record.warehouseId,
      warehouseCode: record.warehouse.code,
      warehouseName: record.warehouse.name,
      onHandQty: record.onHandQty,
      reservedQty: record.reservedQty,
      availableQty: record.availableQty,
      // Schema chưa có mốc đồng bộ ERP riêng: `updated_at` đổi ở MỌI biến động
      // tồn (kể cả giữ chỗ) và đứng yên khi ERP đồng bộ mà số lượng không đổi.
      // Khi làm FE-24 (Sync Inbound Inventory) cần cột `last_synced_at` do job
      // đồng bộ ghi, rồi map sang đây.
      lastSyncedAt: record.updatedAt,
    };
  }
}
