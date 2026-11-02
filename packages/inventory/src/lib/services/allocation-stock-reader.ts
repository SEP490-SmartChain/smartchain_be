import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SalesVelocityService } from './sales-velocity.service';

export interface EligibleAllocationStock {
  readonly warehouseId: string;
  readonly productId: string;
  readonly qty: number;
  readonly expiresOn: string | null;
}
export interface AllocationCostStock extends EligibleAllocationStock {
  readonly lotId: string;
  readonly remainingDays: number | null;
  readonly unitCostVnd: string | null;
  readonly dailyVelocity: string;
  readonly hasSufficientHistory: boolean;
  readonly modelVersion: string;
}
/** Allocation read model; reserveFefo rechecks eligibility under locks before commit. */
@Injectable()
export class AllocationStockReader {
  constructor(private readonly velocity: SalesVelocityService) {}

  async read(
    tx: Prisma.TransactionClient,
    tenantId: string,
    now: Date,
    requestedLotId?: string,
  ): Promise<EligibleAllocationStock[]> {
    const lots = await this.readLots(tx, tenantId, now, requestedLotId);
    const groups = new Map<string, EligibleAllocationStock>();
    for (const lot of lots) {
      const key = `${lot.warehouseId}:${lot.productId}`;
      const previous = groups.get(key);
      groups.set(key, {
        warehouseId: lot.warehouseId,
        productId: lot.productId,
        qty: (previous?.qty ?? 0) + lot.qty,
        expiresOn:
          previous?.expiresOn &&
          (!lot.expiresOn || previous.expiresOn < lot.expiresOn)
            ? previous.expiresOn
            : lot.expiresOn,
      });
    }
    return [...groups.values()];
  }

  async readCostInputs(
    tx: Prisma.TransactionClient,
    tenantId: string,
    now: Date,
    productIds: readonly string[],
    requestedLotId?: string,
  ): Promise<AllocationCostStock[]> {
    const lots = (
      await this.readLots(tx, tenantId, now, requestedLotId)
    ).filter((lot) => productIds.includes(lot.productId));
    const result: AllocationCostStock[] = [];
    for (const productId of new Set(lots.map((lot) => lot.productId))) {
      const summary = await this.velocity.computeInTransaction(
        tx,
        tenantId,
        productId,
      );
      for (const lot of lots.filter((row) => row.productId === productId)) {
        const warehouse = summary.warehouses.find(
          (row) => row.warehouseId === lot.warehouseId,
        );
        if (!warehouse) continue;
        result.push({
          ...lot,
          dailyVelocity: new Prisma.Decimal(warehouse.dailyVelocity).toFixed(
            12,
          ),
          hasSufficientHistory: summary.hasSufficientHistory,
          modelVersion: summary.modelVersion,
        });
      }
    }
    return result;
  }

  private async readLots(
    tx: Prisma.TransactionClient,
    tenantId: string,
    now: Date,
    requestedLotId?: string,
  ): Promise<
    Omit<
      AllocationCostStock,
      'dailyVelocity' | 'hasSufficientHistory' | 'modelVersion'
    >[]
  > {
    return tx.$queryRaw<
      Omit<
        AllocationCostStock,
        'dailyVelocity' | 'hasSufficientHistory' | 'modelVersion'
      >[]
    >(Prisma.sql`
      SELECT s.warehouse_id AS "warehouseId",s.product_id AS "productId",sum(s.available_qty)::integer AS qty,
        l.id AS "lotId", l.expires_on::text AS "expiresOn", p.declared_cost_vnd::text AS "unitCostVnd",
        CASE WHEN p.track_expiry THEN greatest(0,l.expires_on-(${now}::timestamptz AT TIME ZONE w.time_zone)::date-p.min_outbound_days) ELSE NULL END AS "remainingDays"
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
      GROUP BY s.warehouse_id,s.product_id,l.id,p.declared_cost_vnd,p.track_expiry,p.min_outbound_days,w.time_zone
      ORDER BY s.warehouse_id,s.product_id,l.expires_on NULLS LAST,l.first_received_at,l.id`);
  }
}
