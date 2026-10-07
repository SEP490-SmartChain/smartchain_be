import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { type OrcaRlsContext, PrismaService } from '@smartchain/db';

import type {
  InventoryStockLevel,
  InventoryStockListFilter,
  InventoryStockPage,
  InventoryStockSummary,
} from '../domain/inventory-stock.types';
import { InventoryStockRepository } from './inventory-stock.repository';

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
      // Pagination operates on SKU × warehouse groups, never on the individual lot/bin rows.
      // The lowest position id is the stable anchor used by the existing public cursor contract.
      const search = filter.search
        ? `%${escapeLikePattern(filter.search)}%`
        : undefined;
      // Cast UUID to text for MIN: PostgreSQL has UUID ordering but no MIN(uuid) aggregate.
      // Group, metadata and sums are read in one statement under the actor's RLS context.
      const groups = await tx.$queryRaw<InventoryStockLevel[]>(Prisma.sql`
        SELECT MIN(s.id::text COLLATE "C")::uuid AS id,
          s.product_id AS "productId", p.sku, p.name AS "productName",
          s.warehouse_id AS "warehouseId", w.code AS "warehouseCode", w.name AS "warehouseName",
          SUM(s.on_hand_qty)::integer AS "onHandQty",
          SUM(s.reserved_qty)::integer AS "reservedQty",
          SUM(s.available_qty)::integer AS "availableQty",
          MAX(s.updated_at) AS "lastSyncedAt"
        FROM inventory_stocks s
        JOIN products p ON p.id = s.product_id AND p.tenant_id = s.tenant_id
        JOIN warehouses w ON w.id = s.warehouse_id
        WHERE s.tenant_id = ${tenantId}::uuid AND p.deleted_at IS NULL AND w.deleted_at IS NULL
          ${filter.warehouseId === undefined ? Prisma.empty : Prisma.sql`AND s.warehouse_id = ${filter.warehouseId}::uuid`}
          ${search === undefined ? Prisma.empty : Prisma.sql`AND (p.sku ILIKE ${search} OR p.name ILIKE ${search})`}
        GROUP BY s.product_id, s.warehouse_id, p.sku, p.name, w.code, w.name
        ${filter.cursor === undefined ? Prisma.empty : Prisma.sql`HAVING MIN(s.id::text COLLATE "C")::uuid > ${filter.cursor}::uuid`}
        ORDER BY MIN(s.id::text COLLATE "C")::uuid ASC
        LIMIT ${filter.limit + 1}
      `);
      const hasNext = groups.length > filter.limit;
      const items = groups.slice(0, filter.limit);
      return {
        items,
        pagination: {
          limit: filter.limit,
          hasNext,
          nextCursor: hasNext ? (items.at(-1)?.id ?? null) : null,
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
      // Prisma cannot compare a lot's expiry with its SKU's outbound threshold. This read-only,
      // parameterized query runs under the same actor RLS transaction, including joined resources.
      const [available] = await tx.$queryRaw<
        { availableUnits: number }[]
      >(Prisma.sql`
        SELECT COALESCE(SUM(s.available_qty), 0)::integer AS "availableUnits"
        FROM inventory_stocks s
        JOIN products p ON p.id = s.product_id AND p.tenant_id = s.tenant_id
        JOIN warehouses w ON w.id = s.warehouse_id
        JOIN product_lots l ON l.id = s.lot_id AND l.tenant_id = s.tenant_id
        JOIN bin_locations b ON b.id = s.bin_id AND b.warehouse_id = s.warehouse_id
        JOIN warehouse_zones z ON z.id = b.zone_id
        WHERE s.tenant_id = ${tenantId}::uuid
          AND s.position_kind = 'LOT_BIN' AND s.stock_state = 'SELLABLE'
          AND p.deleted_at IS NULL AND p.is_active
          AND w.deleted_at IS NULL AND w.status = 'ACTIVE' AND w.ownership_scope = 'PLATFORM'
          AND b.is_active AND z.is_active AND z.zone_type = 'STORAGE'
          AND l.status IN ('SELLABLE', 'NEAR_EXPIRY')
          AND (NOT p.track_expiry OR l.expires_on >=
            (CURRENT_TIMESTAMP AT TIME ZONE w.time_zone)::date + p.min_outbound_days)
      `);

      return {
        totalSkus,
        availableUnits: available?.availableUnits ?? 0,
      };
    };

    return this.db.withOrcaContext(context, run);
  }
}
