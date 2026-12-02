import { createHash, randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { ApplicationError, RealtimeEventBusPort } from '@orca/shared';

import { planPutaway } from '../domain/putaway-plan';
import { readPutawayCandidates } from './putaway-bin-candidates';
import { InventoryClock } from '../adapters/inventory-clock';

export const PUTAWAY_QUEUE = 'q.inbound.putaway';
export interface PutawayPlanningResult {
  readonly status: 'PLANNED' | 'NO_WORK' | 'CAPACITY_REQUIRED';
  readonly taskIds: readonly string[];
}

@Injectable()
export class PutawayPlanningService {
  private cursor: string | undefined;
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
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
    return this.db
      .withSystemJobContext(
        'inbound_putaway',
        'execution.create',
        async (tx): Promise<PutawayPlanningResult> => {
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
            where: {
              tenantId,
              receivingRecordId: recordId,
              taskKind: 'INBOUND',
            },
            select: { qty: true, status: true },
          });
          const remaining =
            record.acceptedQty -
            existing
              .filter((t) => t.status !== 'CANCELLED')
              .reduce((n, t) => n + t.qty, 0);
          if (remaining <= 0) return { status: 'NO_WORK', taskIds: [] };
          const [sourceHolds] = await tx.$queryRaw<[{ qty: number }]>`
            SELECT coalesce(sum(qty-confirmed_qty),0)::integer qty
            FROM putaway_tasks WHERE tenant_id=${tenantId}::uuid
              AND warehouse_id=${record.warehouseId}::uuid AND from_bin_id=${ledger.binId}::uuid
              AND lot_id=${record.lotId}::uuid AND task_kind='INBOUND' AND status IN ('OPEN','ASSIGNED')
          `;
          if (source.availableQty - sourceHolds.qty < remaining)
            return { status: 'NO_WORK', taskIds: [] };
          const candidates = await readPutawayCandidates(
            tx,
            {
              tenantId,
              warehouseId: record.warehouseId,
              productId: source.productId,
              lotId: record.lotId,
              unitWeightG,
              unitVolumeM3,
            },
            remaining,
          );
          const parts = planPutaway(remaining, candidates);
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
          await this.event(
            tx,
            record,
            'inbound.putaway_planned',
            taskIds,
            false,
          );
          return { status: 'PLANNED' as const, taskIds };
        },
        { jobId: recordId, tenantId },
      )
      .then((res) => {
        if (res.status === 'PLANNED') {
          void this.realtime
            ?.emitDomainSignal({
              dedupKey: `putaway-plan-ready:${recordId}`,
              topic: 'putaway.plan_ready',
              tenantId,
              payload: {
                receivingRecordId: recordId,
                taskIds: res.taskIds,
                taskCount: res.taskIds.length,
              },
            })
            .catch(() => undefined);
        } else if (res.status === 'CAPACITY_REQUIRED') {
          void this.realtime
            ?.emitDomainSignal({
              dedupKey: `putaway-capacity-required:${recordId}`,
              topic: 'putaway.capacity_required',
              tenantId,
              payload: { receivingRecordId: recordId },
            })
            .catch(() => undefined);
        }
        return res;
      });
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
