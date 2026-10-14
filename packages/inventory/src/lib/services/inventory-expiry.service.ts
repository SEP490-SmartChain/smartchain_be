import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@smartchain/db';
import type { CursorPaginatedData } from '@smartchain/shared';
import { InventoryClock } from '../adapters/inventory-clock';
import { ExpiryQueryDto } from '../dto/expiry-query.dto';
import { inventoryError } from '../domain/inventory-operation.errors';

export interface NearExpiryPosition {
  id: string;
  lotId: string;
  warehouseId: string;
  warehouseCode: string;
  sku: string;
  productName: string;
  lotCode: string;
  binCode: string;
  expiresOn: string | null;
  remainingDays: number | null;
  lotStatus: string;
  onHandQty: number;
  reservedQty: number;
  availableQty: number;
  minOutboundDays: number;
  warningDays: number;
  isBlocked: boolean;
  stockVersion: number;
  lotVersion: number;
}
@Injectable()
export class InventoryExpiryService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
  ) {}
  async list(
    query: ExpiryQueryDto,
    context: OrcaRlsContext,
  ): Promise<CursorPaginatedData<NearExpiryPosition>> {
    if (context.actorScope === 'SYSTEM' || context.action !== 'inventory.read')
      throw inventoryError('FORBIDDEN', 'Authorized inventory scope required.');
    if (
      context.actorScope === 'PLATFORM' &&
      (!query.warehouseId || query.warehouseId !== context.warehouseId)
    )
      throw inventoryError(
        'WAREHOUSE_REQUIRED',
        'Choose an assigned warehouse.',
      );
    const search = `%${(query.search ?? '').replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return this.db.withOrcaContext(context, async (tx) => {
      const rows = await tx.$queryRaw<NearExpiryPosition[]>(Prisma.sql`
        SELECT s.id,l.id AS "lotId",w.id AS "warehouseId",w.code AS "warehouseCode",p.sku,p.name AS "productName",
        l.lot_code AS "lotCode",b.code AS "binCode",l.expires_on::text AS "expiresOn",
        (l.expires_on-(${this.clock.now()}::timestamptz AT TIME ZONE w.time_zone)::date)::integer AS "remainingDays",
        l.status::text AS "lotStatus",s.on_hand_qty AS "onHandQty",s.reserved_qty AS "reservedQty",s.available_qty AS "availableQty",
        p.min_outbound_days AS "minOutboundDays",orca_inventory_warning_days(s.tenant_id,s.warehouse_id,p.near_expiry_days) AS "warningDays",s.version AS "stockVersion",l.version AS "lotVersion",
        (s.stock_state<>'SELLABLE' OR l.status NOT IN ('SELLABLE','NEAR_EXPIRY') OR l.expires_on IS NULL
        OR l.expires_on<=(${this.clock.now()}::timestamptz AT TIME ZONE w.time_zone)::date
        OR l.expires_on<(${this.clock.now()}::timestamptz AT TIME ZONE w.time_zone)::date+p.min_outbound_days) AS "isBlocked"
        FROM inventory_stocks s JOIN product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id
        JOIN products p ON p.id=s.product_id AND p.tenant_id=s.tenant_id JOIN warehouses w ON w.id=s.warehouse_id
        JOIN bin_locations b ON b.id=s.bin_id AND b.warehouse_id=s.warehouse_id
        WHERE s.on_hand_qty>0 AND s.position_kind='LOT_BIN' AND p.track_expiry
        AND (l.expires_on IS NULL OR l.status IN ('NEAR_EXPIRY','NEAR_EXPIRY_LOCKED','EXPIRED','RECALLED')
        OR l.expires_on<=(${this.clock.now()}::timestamptz AT TIME ZONE w.time_zone)::date+GREATEST(orca_inventory_warning_days(s.tenant_id,s.warehouse_id,p.near_expiry_days),p.min_outbound_days))
        ${context.actorScope === 'TENANT' ? Prisma.sql`AND s.tenant_id=${context.tenantId}::uuid` : Prisma.empty}
        ${query.warehouseId ? Prisma.sql`AND s.warehouse_id=${query.warehouseId}::uuid` : Prisma.empty}
        ${query.cursor ? Prisma.sql`AND s.id>${query.cursor}::uuid` : Prisma.empty}
        AND (p.sku ILIKE ${search} OR p.name ILIKE ${search} OR l.lot_code ILIKE ${search})
        ORDER BY s.id LIMIT ${query.limit + 1}`);
      const items = rows.slice(0, query.limit),
        hasNext = rows.length > query.limit;
      return {
        items,
        pagination: {
          limit: query.limit,
          hasNext,
          nextCursor: hasNext ? (items.at(-1)?.id ?? null) : null,
        },
      };
    });
  }
}
