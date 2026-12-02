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
      capacity.free_weight::text AS "freeWeightG",
      capacity.free_volume::text AS "freeVolumeM3",
      CASE WHEN owned.same_lot THEN 0 WHEN owned.same_sku THEN 1
        WHEN EXISTS (SELECT 1 FROM bin_occupancies o WHERE o.bin_id=b.id AND o.tenant_id=${source.tenantId}::uuid)
        THEN 2 ELSE 3 END::integer AS preference
    FROM bin_locations b
    JOIN warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=b.warehouse_id
    JOIN warehouses w ON w.id=b.warehouse_id
    CROSS JOIN LATERAL public.orca_operational_bin_space(b.warehouse_id,b.id) capacity
    CROSS JOIN LATERAL (
      SELECT bool_or(i.lot_id=${source.lotId}::uuid) AS same_lot,
        bool_or(i.product_id=${source.productId}::uuid) AS same_sku
      FROM inventory_stocks i
      WHERE i.bin_id=b.id AND i.tenant_id=${source.tenantId}::uuid AND i.on_hand_qty>0
    ) owned
    WHERE b.warehouse_id=${source.warehouseId}::uuid AND b.is_active AND z.is_active
      AND z.zone_type='STORAGE' AND w.ownership_scope='PLATFORM' AND w.status='ACTIVE'
    ORDER BY b.code,b.id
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
