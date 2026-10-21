import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export interface EligibleAllocationStock {
  readonly warehouseId: string;
  readonly productId: string;
  readonly qty: number;
  readonly expiresOn: string | null;
}
/** Allocation read model; reserveFefo rechecks eligibility under locks before commit. */
@Injectable()
export class AllocationStockReader {
  async read(
    tx: Prisma.TransactionClient,
    tenantId: string,
    now: Date,
    requestedLotId?: string,
  ): Promise<EligibleAllocationStock[]> {
    return tx.$queryRaw<EligibleAllocationStock[]>(Prisma.sql`
      SELECT s.warehouse_id AS "warehouseId",s.product_id AS "productId",sum(s.available_qty)::integer AS qty,
        min(l.expires_on)::text AS "expiresOn"
      FROM inventory_stocks s JOIN product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id
      JOIN products p ON p.id=s.product_id AND p.tenant_id=s.tenant_id
      JOIN warehouses w ON w.id=s.warehouse_id JOIN bin_locations b ON b.id=s.bin_id
      JOIN warehouse_zones z ON z.id=b.zone_id
      WHERE s.tenant_id=${tenantId}::uuid AND s.position_kind='LOT_BIN' AND s.stock_state='SELLABLE'
        AND (${requestedLotId ?? null}::uuid IS NULL OR s.lot_id=${requestedLotId ?? null}::uuid)
        AND s.available_qty>0 AND l.status IN ('SELLABLE','NEAR_EXPIRY')
        AND public.orca_stock_pickable(s.id,s.tenant_id,s.warehouse_id)
        AND p.is_active AND p.deleted_at IS NULL AND w.status='ACTIVE' AND w.deleted_at IS NULL
        AND b.is_active AND z.is_active AND z.zone_type='STORAGE'
        AND (NOT p.track_expiry OR (l.expires_on IS NOT NULL
          AND l.expires_on>(${now}::timestamptz AT TIME ZONE w.time_zone)::date
          AND l.expires_on>=(${now}::timestamptz AT TIME ZONE w.time_zone)::date+p.min_outbound_days))
      GROUP BY s.warehouse_id,s.product_id`);
  }
}
