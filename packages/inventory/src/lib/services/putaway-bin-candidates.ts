import { Prisma } from '@prisma/client';

import type { PutawayBinCandidate } from '../domain/putaway-plan';

/** Shared by the planner and its read-only waiting view; values are live snapshots. */
export async function readPutawayCandidates(
  tx: Prisma.TransactionClient,
  source: {
    tenantId: string;
    warehouseId: string;
    productId: string;
    lotId: string;
    unitWeightG: number;
    unitVolumeM3: Prisma.Decimal;
  },
  quantity: number,
): Promise<PutawayBinCandidate[]> {
  const bins = await tx.$queryRaw<
    {
      id: string;
      code: string;
      freeWeightG: string;
      freeVolumeM3: string;
      preference: PutawayBinCandidate['preference'];
    }[]
  >(Prisma.sql`
    SELECT b.id,b.code,
      (b.max_weight_g-coalesce(s.weight,0)-coalesce(p.weight,0))::text AS "freeWeightG",
      (b.max_volume_m3-coalesce(s.volume,0)-coalesce(p.volume,0))::text AS "freeVolumeM3",
      CASE WHEN coalesce(s.same_lot,false) THEN 0 WHEN coalesce(s.same_sku,false) THEN 1 WHEN o.tenant_id=${source.tenantId}::uuid THEN 2 ELSE 3 END::integer AS preference
    FROM bin_locations b JOIN warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=b.warehouse_id
    JOIN warehouses w ON w.id=b.warehouse_id
    LEFT JOIN bin_occupancies o ON o.bin_id=b.id
    LEFT JOIN LATERAL (SELECT sum(i.on_hand_qty::numeric*i.unit_weight_g) AS weight,sum(i.on_hand_qty::numeric*i.unit_volume_m3) AS volume,
      bool_or(i.on_hand_qty>0 AND i.product_id=${source.productId}::uuid AND i.lot_id=${source.lotId}::uuid) AS same_lot,
      bool_or(i.on_hand_qty>0 AND i.product_id=${source.productId}::uuid) AS same_sku
      FROM inventory_stocks i WHERE i.bin_id=b.id AND i.tenant_id=${source.tenantId}::uuid) s ON true
    LEFT JOIN LATERAL (SELECT sum((t.qty-t.confirmed_qty)::numeric*i.unit_weight_g) AS weight,sum((t.qty-t.confirmed_qty)::numeric*i.unit_volume_m3) AS volume
      FROM putaway_tasks t JOIN inventory_stocks i ON i.tenant_id=t.tenant_id AND i.lot_id=t.lot_id AND i.bin_id=t.from_bin_id AND i.stock_state='RECEIVING'
      WHERE t.to_bin_id=b.id AND t.tenant_id=${source.tenantId}::uuid AND t.task_kind='INBOUND' AND t.status IN ('OPEN','ASSIGNED')) p ON true
    WHERE b.warehouse_id=${source.warehouseId}::uuid AND b.is_active AND z.is_active AND z.zone_type='STORAGE' AND w.ownership_scope='PLATFORM' AND w.status='ACTIVE'
      AND (o.tenant_id IS NULL OR o.tenant_id=${source.tenantId}::uuid) ORDER BY b.code,b.id
  `);
  return bins.map((bin) => ({
    binId: bin.id,
    code: bin.code,
    preference: bin.preference,
    freeUnits: Prisma.Decimal.max(
      0,
      Prisma.Decimal.min(
        quantity,
        new Prisma.Decimal(bin.freeWeightG).div(source.unitWeightG).floor(),
        new Prisma.Decimal(bin.freeVolumeM3).div(source.unitVolumeM3).floor(),
      ),
    ).toNumber(),
  }));
}
