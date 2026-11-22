import { Prisma } from '@prisma/client';

export type ReceivingBinBlocker = 'WEIGHT' | 'VOLUME' | 'OWNER' | 'ZONE';

export interface ReceivingBinCapacity {
  readonly id: string;
  readonly code: string;
  readonly zoneId: string;
  readonly zoneType: 'RECEIVING' | 'QUARANTINE';
  readonly maxWeightG: string;
  readonly maxVolumeM3: string;
  readonly availableWeightG: string;
  readonly availableVolumeM3: string;
  readonly sellerAllowed: boolean;
}

/** Assigned warehouse read model; occupancy identity and other Sellers' stock stay internal. */
export async function readReceivingBins(
  tx: Prisma.TransactionClient,
  warehouseId: string,
  sellerId: string,
  filter: Prisma.Sql,
): Promise<ReceivingBinCapacity[]> {
  return tx.$queryRaw<ReceivingBinCapacity[]>(Prisma.sql`
    SELECT b.id,b.code,b.zone_id AS "zoneId",z.zone_type::text AS "zoneType",
      b.max_weight_g::text AS "maxWeightG",b.max_volume_m3::text AS "maxVolumeM3",
      greatest(b.max_weight_g-coalesce(used.weight,0),0)::text AS "availableWeightG",
      greatest(b.max_volume_m3-coalesce(used.volume,0),0)::text AS "availableVolumeM3",
      (o.tenant_id IS NULL OR o.tenant_id=${sellerId}::uuid) AS "sellerAllowed"
    FROM bin_locations b
    JOIN warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=b.warehouse_id
    LEFT JOIN bin_occupancies o ON o.bin_id=b.id AND o.warehouse_id=b.warehouse_id
    LEFT JOIN LATERAL (
      SELECT sum(s.on_hand_qty::numeric*s.unit_weight_g) AS weight,
        sum(s.on_hand_qty::numeric*s.unit_volume_m3) AS volume
      FROM inventory_stocks s WHERE s.bin_id=b.id AND s.warehouse_id=b.warehouse_id
    ) used ON true
    WHERE b.warehouse_id=${warehouseId}::uuid AND b.is_active AND z.is_active
      AND z.zone_type IN ('RECEIVING','QUARANTINE') ${filter}
    ORDER BY b.code,b.id LIMIT 501
  `);
}

export interface ReceivingLoad {
  readonly unitWeightG: number;
  readonly unitVolumeM3: Prisma.Decimal;
  readonly primaryQty: number;
  readonly quarantineQty: number;
  readonly primaryRequiresQuarantine: boolean;
}

export type ReceivingBinChoice =
  | { readonly binId: string; readonly quarantineBinId?: string }
  | { readonly blocker: 'NO_RECEIVING_BIN' | 'NO_QUARANTINE_BIN' };

/**
 * Picks the first eligible staging bin in code order so Staff no longer selects one by hand.
 * Good stock stays in a RECEIVING zone; quarantined units need a distinct QUARANTINE bin.
 */
export function chooseReceivingBins(
  bins: readonly ReceivingBinCapacity[],
  load: ReceivingLoad,
): ReceivingBinChoice {
  const fits = (
    bin: ReceivingBinCapacity,
    quantity: number,
    quarantine: boolean,
  ) =>
    bin.zoneType === (quarantine ? 'QUARANTINE' : 'RECEIVING') &&
    receivingBinBlocker(
      bin,
      load.unitWeightG,
      load.unitVolumeM3,
      quantity,
      quarantine,
    ) === null;
  const primary = bins.find((bin) =>
    fits(bin, load.primaryQty, load.primaryRequiresQuarantine),
  );
  if (!primary)
    return {
      blocker: load.primaryRequiresQuarantine
        ? 'NO_QUARANTINE_BIN'
        : 'NO_RECEIVING_BIN',
    };
  if (load.quarantineQty <= 0) return { binId: primary.id };
  const quarantine = bins.find(
    (bin) => bin.id !== primary.id && fits(bin, load.quarantineQty, true),
  );
  return quarantine
    ? { binId: primary.id, quarantineBinId: quarantine.id }
    : { blocker: 'NO_QUARANTINE_BIN' };
}

export function receivingBinBlocker(
  bin: ReceivingBinCapacity,
  unitWeightG: number,
  unitVolumeM3: Prisma.Decimal,
  quantity: number,
  requiresQuarantine: boolean,
): ReceivingBinBlocker | null {
  if (requiresQuarantine && bin.zoneType !== 'QUARANTINE') return 'ZONE';
  if (!bin.sellerAllowed) return 'OWNER';
  if (new Prisma.Decimal(unitWeightG).mul(quantity).gt(bin.availableWeightG))
    return 'WEIGHT';
  if (unitVolumeM3.mul(quantity).gt(bin.availableVolumeM3)) return 'VOLUME';
  return null;
}
