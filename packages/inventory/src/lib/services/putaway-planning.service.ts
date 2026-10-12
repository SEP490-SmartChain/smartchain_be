import { createHash, randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import { planPutaway, type PutawayBinCandidate } from '../domain/putaway-plan';
import { InventoryClock } from '../adapters/inventory-clock';

export const PUTAWAY_QUEUE = 'q.inbound.putaway';
export interface PutawayPlanningResult {
  readonly status: 'PLANNED' | 'NO_WORK' | 'CAPACITY_REQUIRED';
  readonly taskIds: readonly string[];
}
interface BinCapacity {
  id: string;
  code: string;
  freeWeightG: string;
  freeVolumeM3: string;
  preference: PutawayBinCandidate['preference'];
}

@Injectable()
export class PutawayPlanningService {
  private cursor: string | undefined;
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
  ) {}

  async sweep(): Promise<{ planned: number; capacityRequired: number }> {
    // Recovery discovery is persisted-state based; no stock effect depends on queue delivery once.
    const rows = await this.db.withSystemJobContext(
      'inbound_putaway',
      'execution.read',
      (tx) =>
        tx.receivingRecord.findMany({
          where: this.cursor ? { id: { gt: this.cursor } } : {},
          select: { id: true, tenantId: true },
          orderBy: { id: 'asc' },
          take: 100,
        }),
    );
    if (!rows.length) this.cursor = undefined;
    let planned = 0,
      capacityRequired = 0;
    for (const row of rows) {
      const result = await this.generate(row.id, row.tenantId);
      this.cursor = row.id;
      if (result.status === 'PLANNED') planned += result.taskIds.length;
      if (result.status === 'CAPACITY_REQUIRED') capacityRequired++;
    }
    return { planned, capacityRequired };
  }

  async generate(
    recordId: string,
    tenantId: string,
  ): Promise<PutawayPlanningResult> {
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (![recordId, tenantId].every((id) => uuid.test(id)))
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'INBOUND.PUTAWAY_INVALID',
        message: 'A persisted physical receipt scope is required.',
      });
    return this.db.withSystemJobContext(
      'inbound_putaway',
      'execution.create',
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`putaway-plan:${recordId}`},0))`;
        await tx.$queryRaw`SELECT id FROM receiving_records WHERE id=${recordId}::uuid FOR UPDATE`;
        const record = await tx.receivingRecord.findFirst({
          where: { id: recordId, tenantId },
        });
        if (!record) return { status: 'NO_WORK', taskIds: [] };
        const ledger = await tx.inventoryTransaction.findFirst({
          where: {
            tenantId,
            refType: 'receiving_record',
            refId: recordId,
            type: 'RECEIVE',
            onHandDelta: record.acceptedQty,
            orcaStock: { stockState: 'RECEIVING', lotId: record.lotId },
          },
          select: { stockId: true, binId: true },
        });
        if (!ledger?.stockId || !ledger.binId)
          return { status: 'NO_WORK', taskIds: [] };
        // Bin-before-stock order matches the physical inventory facade. No stock quantity is edited.
        await tx.$queryRaw`SELECT b.id FROM bin_locations b JOIN warehouse_zones z ON z.id=b.zone_id WHERE b.warehouse_id=${record.warehouseId}::uuid AND b.is_active AND z.is_active AND (z.zone_type='STORAGE' OR b.id=${ledger.binId}::uuid) ORDER BY b.id FOR UPDATE OF b`;
        await tx.$queryRaw`SELECT id FROM inventory_stocks WHERE id=${ledger.stockId}::uuid FOR UPDATE`;
        const source = await tx.inventoryStock.findFirst({
          where: {
            id: ledger.stockId,
            tenantId,
            stockState: 'RECEIVING',
            lotId: record.lotId,
            binId: ledger.binId,
          },
        });
        if (
          !source?.unitWeightG ||
          !source.unitVolumeM3 ||
          source.unitVolumeM3.lte(0)
        )
          return { status: 'NO_WORK', taskIds: [] };
        const unitWeightG = source.unitWeightG;
        const unitVolumeM3 = source.unitVolumeM3;
        const existing = await tx.putawayTask.findMany({
          where: { tenantId, receivingRecordId: recordId, taskKind: 'INBOUND' },
          select: { qty: true, status: true },
        });
        const remaining =
          record.acceptedQty -
          existing
            .filter((t) => t.status !== 'CANCELLED')
            .reduce((n, t) => n + t.qty, 0);
        if (remaining <= 0) return { status: 'NO_WORK', taskIds: [] };
        const bins = await tx.$queryRaw<BinCapacity[]>`
          SELECT b.id,b.code,
            (b.max_weight_g-coalesce(s.weight,0)-coalesce(p.weight,0))::text AS "freeWeightG",
            (b.max_volume_m3-coalesce(s.volume,0)-coalesce(p.volume,0))::text AS "freeVolumeM3",
            CASE WHEN coalesce(s.same_lot,false) THEN 0 WHEN coalesce(s.same_sku,false) THEN 1 WHEN o.tenant_id=${tenantId}::uuid THEN 2 ELSE 3 END::integer AS preference
          FROM bin_locations b JOIN warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=b.warehouse_id
          JOIN warehouses w ON w.id=b.warehouse_id
          LEFT JOIN bin_occupancies o ON o.bin_id=b.id
          LEFT JOIN LATERAL (SELECT sum(i.on_hand_qty::numeric*i.unit_weight_g) AS weight,sum(i.on_hand_qty::numeric*i.unit_volume_m3) AS volume,
            bool_or(i.on_hand_qty>0 AND i.product_id=${source.productId}::uuid AND i.lot_id=${record.lotId}::uuid) AS same_lot,
            bool_or(i.on_hand_qty>0 AND i.product_id=${source.productId}::uuid) AS same_sku
            FROM inventory_stocks i WHERE i.bin_id=b.id AND i.tenant_id=${tenantId}::uuid) s ON true
          LEFT JOIN LATERAL (SELECT sum((t.qty-t.confirmed_qty)::numeric*i.unit_weight_g) AS weight,sum((t.qty-t.confirmed_qty)::numeric*i.unit_volume_m3) AS volume
            FROM putaway_tasks t JOIN inventory_stocks i ON i.tenant_id=t.tenant_id AND i.lot_id=t.lot_id AND i.bin_id=t.from_bin_id AND i.stock_state='RECEIVING'
            WHERE t.to_bin_id=b.id AND t.tenant_id=${tenantId}::uuid AND t.task_kind='INBOUND' AND t.status IN ('OPEN','ASSIGNED')) p ON true
          WHERE b.warehouse_id=${record.warehouseId}::uuid AND b.is_active AND z.is_active AND z.zone_type='STORAGE' AND w.ownership_scope='PLATFORM' AND w.status='ACTIVE'
            AND (o.tenant_id IS NULL OR o.tenant_id=${tenantId}::uuid) ORDER BY b.code,b.id`;
        const candidates = bins.map((b): PutawayBinCandidate => {
          const weight = new Prisma.Decimal(b.freeWeightG)
            .div(unitWeightG)
            .floor();
          const volume = new Prisma.Decimal(b.freeVolumeM3)
            .div(unitVolumeM3)
            .floor();
          return {
            binId: b.id,
            code: b.code,
            preference: b.preference,
            freeUnits: Prisma.Decimal.max(
              0,
              Prisma.Decimal.min(remaining, weight, volume),
            ).toNumber(),
          };
        });
        const parts =
          source.availableQty >= remaining
            ? planPutaway(remaining, candidates)
            : null;
        if (!parts) {
          await this.event(
            tx,
            record,
            'inbound.putaway_capacity_required',
            [],
            true,
          );
          return { status: 'CAPACITY_REQUIRED', taskIds: [] };
        }
        const taskIds: string[] = [];
        for (const [index, part] of parts.entries()) {
          await tx.binOccupancy.createMany({
            data: [
              {
                binId: part.binId,
                tenantId,
                warehouseId: record.warehouseId,
                claimedAt: this.clock.now(),
              },
            ],
            skipDuplicates: true,
          });
          const task = await tx.putawayTask.create({
            data: {
              tenantId,
              warehouseId: record.warehouseId,
              taskKind: 'INBOUND',
              sourceRefType: 'receiving_record',
              sourceRefId: recordId,
              receivingRecordId: recordId,
              lotId: record.lotId,
              fromBinId: ledger.binId,
              toBinId: part.binId,
              qty: part.qty,
              confirmedQty: 0,
              status: 'OPEN',
              operationKey: `putaway-plan:${recordId}:${existing.length + index}`,
            },
          });
          taskIds.push(task.id);
        }
        await this.event(tx, record, 'inbound.putaway_planned', taskIds, false);
        return { status: 'PLANNED', taskIds };
      },
      { jobId: recordId, tenantId },
    );
  }

  private async event(
    tx: Prisma.TransactionClient,
    record: { id: string; tenantId: string; warehouseId: string },
    type: string,
    taskIds: readonly string[],
    deduplicate: boolean,
  ): Promise<void> {
    const hex = createHash('sha256')
      .update(`${type}:${record.id}`)
      .digest('hex');
    const stableId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    await tx.outboxEvent.createMany({
      data: [
        {
          id: deduplicate ? stableId : randomUUID(),
          tenantId: record.tenantId,
          warehouseId: record.warehouseId,
          ownerScope: 'TENANT',
          aggregateType: 'receiving_record',
          aggregateId: record.id,
          type,
          payload: {
            version: 1,
            receivingRecordId: record.id,
            taskIds: [...taskIds],
          },
        },
      ],
      skipDuplicates: deduplicate,
    });
  }
}
