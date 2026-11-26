import { Prisma } from '@prisma/client';

import { planPutaway } from '../domain/putaway-plan';
import { readPutawayCandidates } from './putaway-bin-candidates';

export type PutawayWaitingReason =
  | 'STOCK_REQUIRED'
  | 'CAPACITY_REQUIRED'
  | 'PLANNING'
  | 'QUARANTINED'
  | 'INELIGIBLE'
  | 'SOURCE_UNAVAILABLE';

interface WaitingRow {
  receivingRecordId: string;
  tenantId: string;
  warehouseId: string;
  productId: string;
  lotId: string;
  asnCode: string;
  sku: string;
  productName: string;
  lotCode: string;
  quantity: number;
  unitWeightG: number;
  unitVolumeM3: string;
  fromBinCode: string | null;
  recognized: boolean;
  quarantined: boolean;
  eligible: boolean;
  sourceId: string | null;
  sourceAvailableQty: number;
}

/** Assigned ASN read model. It classifies current persisted state without scheduling writes. */
export async function readWaitingPutaway(
  tx: Prisma.TransactionClient,
  warehouseId: string,
  cursor?: string,
  asnId?: string,
) {
  const rows = await tx.$queryRaw<WaitingRow[]>(Prisma.sql`
    SELECT r.id AS "receivingRecordId",r.tenant_id AS "tenantId",r.warehouse_id AS "warehouseId",
      p.id AS "productId",l.id AS "lotId",a.asn_code AS "asnCode",p.sku,p.name AS "productName",l.lot_code AS "lotCode",
      (r.accepted_qty-coalesce(planned.qty,0))::integer AS quantity,
      coalesce(src.unit_weight_g,p.weight_g) AS "unitWeightG",
      coalesce(src.unit_volume_m3,round(p.length_cm*p.width_cm*p.height_cm/1000000,6))::text AS "unitVolumeM3",
      coalesce(src.code,recognized.code) AS "fromBinCode",
      coalesce(recognized.received,false) AS recognized,coalesce(recognized.quarantined,false) AS quarantined,
      (p.is_active AND l.status IN ('SELLABLE','NEAR_EXPIRY')
        AND (l.expires_on IS NULL OR l.expires_on>=(CURRENT_TIMESTAMP AT TIME ZONE w.time_zone)::date)
        AND w.status='ACTIVE' AND w.ownership_scope='PLATFORM') AS eligible,
      src.id AS "sourceId",
      greatest(coalesce(src.available_qty,0)-coalesce(held.qty,0),0)::integer AS "sourceAvailableQty"
    FROM receiving_records r
    JOIN inbound_receipts h ON h.id=r.receipt_id AND h.tenant_id=r.tenant_id AND h.warehouse_id=r.warehouse_id
    JOIN inbound_shipments a ON a.id=h.inbound_shipment_id AND a.tenant_id=h.tenant_id AND a.warehouse_id=h.warehouse_id
    JOIN receipt_counts c ON c.id=r.count_id AND c.tenant_id=r.tenant_id AND c.warehouse_id=r.warehouse_id AND c.receiving_round=h.receiving_round
    JOIN product_lots l ON l.id=r.lot_id AND l.tenant_id=r.tenant_id
    JOIN products p ON p.id=l.product_id AND p.tenant_id=l.tenant_id
    JOIN warehouses w ON w.id=r.warehouse_id
    LEFT JOIN LATERAL (
      SELECT sum(t.qty) AS qty FROM putaway_tasks t
      WHERE t.receiving_record_id=r.id AND t.tenant_id=r.tenant_id AND t.warehouse_id=r.warehouse_id
        AND t.task_kind='INBOUND' AND t.status<>'CANCELLED'
    ) planned ON true
    LEFT JOIN LATERAL (
      SELECT s.id,s.bin_id,s.available_qty,s.unit_weight_g,s.unit_volume_m3,b.code
      FROM inventory_transactions x JOIN inventory_stocks s ON s.id=x.stock_id AND s.tenant_id=x.tenant_id AND s.warehouse_id=x.warehouse_id
      JOIN bin_locations b ON b.id=s.bin_id AND b.warehouse_id=s.warehouse_id
      WHERE x.tenant_id=r.tenant_id AND x.warehouse_id=r.warehouse_id AND x.ref_type='receiving_record'
        AND x.ref_id=r.id AND x.type='RECEIVE' AND x.on_hand_delta=r.accepted_qty
        AND s.lot_id=r.lot_id AND s.stock_state='RECEIVING'
      ORDER BY x.created_at,x.id LIMIT 1
    ) src ON true
    LEFT JOIN LATERAL (
      SELECT bool_or(true) AS received,bool_or(s.stock_state='QUARANTINE') AS quarantined,min(b.code) AS code
      FROM inventory_transactions x JOIN inventory_stocks s ON s.id=x.stock_id AND s.tenant_id=x.tenant_id AND s.warehouse_id=x.warehouse_id
      LEFT JOIN bin_locations b ON b.id=s.bin_id AND b.warehouse_id=s.warehouse_id
      WHERE x.tenant_id=r.tenant_id AND x.warehouse_id=r.warehouse_id AND x.ref_type='receiving_record'
        AND x.ref_id=r.id AND x.type='RECEIVE' AND x.on_hand_delta>0
    ) recognized ON true
    LEFT JOIN LATERAL (
      SELECT sum(t.qty-t.confirmed_qty) AS qty FROM putaway_tasks t
      WHERE t.tenant_id=r.tenant_id AND t.warehouse_id=r.warehouse_id AND t.lot_id=r.lot_id
        AND t.from_bin_id=src.bin_id AND t.task_kind='INBOUND' AND t.status IN ('OPEN','ASSIGNED')
    ) held ON true
    WHERE r.warehouse_id=${warehouseId}::uuid AND a.status='READY_FOR_PUTAWAY'
      AND h.status IN ('APPROVED','COMPLETED') AND r.qc_state='APPROVED'
      AND r.approved_by_platform_user_id IS NOT NULL AND r.evidence_key LIKE 'receipt-review:%'
      AND r.accepted_qty>coalesce(planned.qty,0)
      ${asnId ? Prisma.sql`AND a.id=${asnId}::uuid` : Prisma.empty}
      ${cursor ? Prisma.sql`AND r.id>${cursor}::uuid` : Prisma.empty}
    ORDER BY r.id LIMIT 101
  `);
  const items = [];
  for (const row of rows.slice(0, 100)) {
    const volume = new Prisma.Decimal(row.unitVolumeM3);
    let reason: PutawayWaitingReason;
    if (!row.eligible || row.unitWeightG <= 0 || volume.lte(0))
      reason = 'INELIGIBLE';
    else if (!row.recognized) reason = 'STOCK_REQUIRED';
    else if (!row.sourceId)
      reason = row.quarantined ? 'QUARANTINED' : 'SOURCE_UNAVAILABLE';
    else if (row.sourceAvailableQty < row.quantity)
      reason = 'SOURCE_UNAVAILABLE';
    else {
      const candidates = await readPutawayCandidates(
        tx,
        { ...row, unitVolumeM3: volume },
        row.quantity,
      );
      reason = planPutaway(row.quantity, candidates)
        ? 'PLANNING'
        : 'CAPACITY_REQUIRED';
    }
    items.push({
      receivingRecordId: row.receivingRecordId,
      asnCode: row.asnCode,
      sku: row.sku,
      productName: row.productName,
      lotCode: row.lotCode,
      quantity: row.quantity,
      weightG: new Prisma.Decimal(row.unitWeightG).mul(row.quantity).toFixed(0),
      volumeM3: volume.mul(row.quantity).toFixed(6),
      fromBinCode: row.fromBinCode,
      reason,
    });
  }
  return {
    items,
    nextCursor:
      rows.length > 100 ? (items.at(-1)?.receivingRecordId ?? null) : null,
  };
}
