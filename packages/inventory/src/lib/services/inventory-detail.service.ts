import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaRlsContext } from '@orca/db';
import type { CursorPaginatedData } from '@orca/shared';

import type {
  InventoryDetailQuery,
  InventoryMovement,
  InventoryPosition,
  InventoryWarehouseShop,
} from '../domain/inventory-detail.types';
import { inventoryError } from '../domain/inventory-operation.errors';

function pattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

@Injectable()
export class InventoryDetailService {
  constructor(private readonly db: PrismaService) {}

  private scope(
    context: OrcaRlsContext,
    query: InventoryDetailQuery,
  ): Prisma.Sql {
    if (context.actorScope === 'SYSTEM' || context.action !== 'inventory.read')
      throw inventoryError(
        'FORBIDDEN',
        'An authorized inventory reader is required.',
      );
    if (context.actorScope === 'TENANT' && query.tenantId)
      throw inventoryError(
        'FORBIDDEN',
        'Seller scope cannot filter by tenantId.',
      );
    if (context.actorScope === 'PLATFORM' && !query.warehouseId)
      throw inventoryError(
        'WAREHOUSE_REQUIRED',
        'Select an assigned warehouse.',
      );
    if (
      context.actorScope === 'PLATFORM' &&
      context.warehouseId !== query.warehouseId
    )
      throw inventoryError('FORBIDDEN', 'Warehouse scope does not match.');
    return context.actorScope === 'TENANT'
      ? Prisma.sql`AND s.tenant_id=${context.tenantId}::uuid`
      : Prisma.empty;
  }

  private filters(query: InventoryDetailQuery): Prisma.Sql {
    return Prisma.sql`
      ${query.warehouseId ? Prisma.sql`AND s.warehouse_id=${query.warehouseId}::uuid` : Prisma.empty}
      ${query.tenantId ? Prisma.sql`AND s.tenant_id=${query.tenantId}::uuid` : Prisma.empty}
      ${query.search ? Prisma.sql`AND (p.sku ILIKE ${pattern(query.search)} OR p.name ILIKE ${pattern(query.search)})` : Prisma.empty}
      ${query.lotCode ? Prisma.sql`AND l.lot_code ILIKE ${pattern(query.lotCode)}` : Prisma.empty}
      ${query.binCode ? Prisma.sql`AND b.code ILIKE ${pattern(query.binCode)}` : Prisma.empty}
    `;
  }

  async shops(
    warehouseId: string,
    context: OrcaRlsContext,
  ): Promise<InventoryWarehouseShop[]> {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.action !== 'inventory.read' ||
      !warehouseId ||
      context.warehouseId !== warehouseId
    )
      throw inventoryError(
        'FORBIDDEN',
        'An assigned warehouse scope is required.',
      );
    return this.db.withOrcaContext(context, (tx) =>
      tx.$queryRaw<InventoryWarehouseShop[]>(Prisma.sql`
        SELECT DISTINCT t.id, t.name
        FROM inventory_stocks s
        JOIN tenants t ON t.id = s.tenant_id
        WHERE s.warehouse_id = ${warehouseId}::uuid AND t.deleted_at IS NULL
        ORDER BY t.name ASC, t.id ASC
        LIMIT 500
      `),
    );
  }

  async positions(
    query: InventoryDetailQuery,
    context: OrcaRlsContext,
  ): Promise<CursorPaginatedData<InventoryPosition>> {
    const scope = this.scope(context, query);
    return this.db.withOrcaContext(context, async (tx) => {
      // Pin product metadata lookup to already-scoped stock identities. Flattening this join
      // can scan the entire product RLS dependency model before applying a narrow SKU search.
      const rows = await tx.$queryRaw<InventoryPosition[]>(Prisma.sql`
        SELECT s.id,s.tenant_id AS "tenantId",t.name AS "tenantName",
          p.sku,p.name AS "productName",w.code AS "warehouseCode",
          l.lot_code AS "lotCode",b.code AS "binCode",l.expires_on::text AS "expiresOn",
          l.status::text AS "lotStatus",s.stock_state::text AS "stockState",s.position_kind::text AS "positionKind",
          s.on_hand_qty AS "onHandQty",s.reserved_qty AS "reservedQty",s.available_qty AS "availableQty",
          CASE WHEN s.position_kind<>'LOT_BIN' OR l.id IS NULL OR b.id IS NULL THEN 'UNMAPPED'
            WHEN NOT p.is_active OR w.status<>'ACTIVE' OR NOT b.is_active OR NOT z.is_active THEN 'INACTIVE'
            WHEN s.stock_state='QUARANTINE' OR l.status NOT IN ('SELLABLE','NEAR_EXPIRY') THEN 'BLOCKED'
            WHEN s.stock_state<>'SELLABLE' OR z.zone_type<>'STORAGE' THEN 'NOT_STORAGE'
            WHEN p.track_expiry AND (l.expires_on IS NULL OR l.expires_on<(CURRENT_TIMESTAMP AT TIME ZONE w.time_zone)::date+p.min_outbound_days) THEN 'SHELF_LIFE'
            ELSE 'ELIGIBLE' END AS "eligibilityReason"
        FROM inventory_stocks s
        JOIN tenants t ON t.id=s.tenant_id
        JOIN LATERAL (
          SELECT p.sku,p.name,p.deleted_at,p.is_active,p.track_expiry,p.min_outbound_days
          FROM products p WHERE p.id=s.product_id AND p.tenant_id=s.tenant_id OFFSET 0
        ) p ON true
        JOIN warehouses w ON w.id=s.warehouse_id LEFT JOIN product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id
        LEFT JOIN bin_locations b ON b.id=s.bin_id AND b.warehouse_id=s.warehouse_id LEFT JOIN warehouse_zones z ON z.id=b.zone_id
        WHERE p.deleted_at IS NULL AND w.deleted_at IS NULL ${scope} ${this.filters(query)}
          ${query.cursor ? Prisma.sql`AND s.id>${query.cursor}::uuid` : Prisma.empty}
          ${query.expiresAfter ? Prisma.sql`AND l.expires_on>=${query.expiresAfter}::date` : Prisma.empty}
          ${query.expiresBefore ? Prisma.sql`AND l.expires_on<=${query.expiresBefore}::date` : Prisma.empty}
          ${query.stockState ? Prisma.sql`AND s.stock_state::text=${query.stockState}` : Prisma.empty}
          ${query.lotStatus ? Prisma.sql`AND l.status::text=${query.lotStatus}` : Prisma.empty}
        ORDER BY s.id LIMIT ${query.limit + 1}
      `);
      return this.page(rows, query.limit);
    });
  }

  async ledger(
    query: InventoryDetailQuery,
    context: OrcaRlsContext,
  ): Promise<CursorPaginatedData<InventoryMovement>> {
    const scope = this.scope(context, query);
    return this.db.withOrcaContext(context, async (tx) => {
      // Preserve the same RLS checks/projection while avoiding a global product dependency scan.
      const rows = await tx.$queryRaw<InventoryMovement[]>(Prisma.sql`
        SELECT s.id,s.tenant_id AS "tenantId",t.name AS "tenantName",
          p.sku,w.code AS "warehouseCode",l.lot_code AS "lotCode",b.code AS "binCode",s.type::text AS type,
          s.on_hand_delta AS "onHandDelta",s.reserved_delta AS "reservedDelta",s.on_hand_after AS "onHandAfter",s.reserved_after AS "reservedAfter",
          s.ref_type AS "refType",s.ref_id AS "refId",COALESCE(s.actor_platform_user_id::text,s.actor_user_id::text,s.system_reference,'LEGACY') AS "actorReference",s.created_at AS "createdAt"
        FROM inventory_transactions s
        JOIN tenants t ON t.id=s.tenant_id
        JOIN LATERAL (
          SELECT p.sku,p.name FROM products p
          WHERE p.id=s.product_id AND p.tenant_id=s.tenant_id OFFSET 0
        ) p ON true
        JOIN warehouses w ON w.id=s.warehouse_id LEFT JOIN product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id
        LEFT JOIN bin_locations b ON b.id=s.bin_id AND b.warehouse_id=s.warehouse_id
        WHERE TRUE ${scope} ${this.filters(query)}
          ${
            query.cursor
              ? Prisma.sql`AND (s.created_at,s.id)<(
            SELECT anchor.created_at,anchor.id FROM inventory_transactions anchor
            WHERE anchor.id=${query.cursor}::uuid
              ${context.actorScope === 'TENANT' ? Prisma.sql`AND anchor.tenant_id=${context.tenantId}::uuid` : Prisma.empty}
              ${query.warehouseId ? Prisma.sql`AND anchor.warehouse_id=${query.warehouseId}::uuid` : Prisma.empty}
          )`
              : Prisma.empty
          }
          ${query.movementType ? Prisma.sql`AND s.type::text=${query.movementType}` : Prisma.empty}
          ${query.from ? Prisma.sql`AND s.created_at>=${query.from}::date::timestamptz` : Prisma.empty}
          ${query.to ? Prisma.sql`AND s.created_at<(${query.to}::date+1)::timestamptz` : Prisma.empty}
        ORDER BY s.created_at DESC,s.id DESC LIMIT ${query.limit + 1}
      `);
      return this.page(rows, query.limit);
    });
  }

  private page<T extends { id: string }>(
    rows: T[],
    limit: number,
  ): CursorPaginatedData<T> {
    const hasNext = rows.length > limit;
    const items = rows.slice(0, limit);
    return {
      items,
      pagination: {
        limit,
        hasNext,
        nextCursor: hasNext ? (items.at(-1)?.id ?? null) : null,
      },
    };
  }
}
