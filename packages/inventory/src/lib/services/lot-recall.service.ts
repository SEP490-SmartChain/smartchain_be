import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';
import { InventoryClock } from '../adapters/inventory-clock';
import {
  isAllocatable,
  planFefo,
  type AllocationCandidate,
} from '../domain/fefo-plan';
import { inventoryError } from '../domain/inventory-operation.errors';
import {
  assertWorkflowVersion,
  workflowJournal,
  workflowReason,
  workflowRole,
} from '../domain/workflow-command';
import { RecallLotDto } from '../dto/return-workflow.dto';
import { PrismaInventoryFacade } from './prisma-inventory-facade';

@Injectable()
export class LotRecallService extends PrismaInventoryFacade {
  constructor(
    db: PrismaService,
    private readonly recallClock: InventoryClock,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {
    super(db, recallClock);
  }
  async recall(id: string, input: RecallLotDto, context: OrcaRlsContext) {
    workflowReason(input.reason);
    if (
      context.actorScope !== 'PLATFORM' ||
      context.action !== 'recall.update' ||
      !context.warehouseId
    )
      throw inventoryError('FORBIDDEN', 'Ops recall authority required.');
    const result = await this.db.withOrcaContext(context, async (tx) => {
      await workflowRole(tx, context, ['OPS_DISPATCHER']);
      const [scope] = await tx.$queryRaw<
        { allowed: boolean }[]
      >`SELECT public.orca_recall_scope(${id}::uuid) AS allowed`;
      if (!scope?.allowed)
        throw inventoryError(
          'FORBIDDEN',
          'Recall requires current assignments for every warehouse holding this lot or its provenance.',
        );
      const lot = await tx.productLot.findFirst({ where: { id } });
      if (!lot) throw inventoryError('NOT_FOUND', 'Lot unavailable.');
      return workflowJournal(
        tx,
        context,
        lot.tenantId,
        context.warehouseId ?? '',
        'lot.recall',
        { ...input, id },
        async () => {
          // Same parent -> parcel lock order as picking and cancellation. Lot state is rechecked under lock.
          const links = await tx.fulfillmentItemLot.findMany({
            where: { lotId: id, tenantId: lot.tenantId },
            select: {
              orcaFulfillmentItem: {
                select: {
                  fulfillmentOrderId: true,
                  fulfillmentOrder: { select: { parentOrderId: true } },
                },
              },
            },
          });
          for (const parent of [
            ...new Set(
              links.map(
                (l) => l.orcaFulfillmentItem.fulfillmentOrder.parentOrderId,
              ),
            ),
          ].sort())
            await tx.$queryRaw`SELECT id FROM orders WHERE id=${parent}::uuid FOR UPDATE`;
          for (const parcel of [
            ...new Set(
              links.map((l) => l.orcaFulfillmentItem.fulfillmentOrderId),
            ),
          ].sort())
            await tx.$queryRaw`SELECT id FROM fulfillment_orders WHERE id=${parcel}::uuid FOR UPDATE`;
          const positions = await tx.inventoryStock.findMany({
            where: {
              tenantId: lot.tenantId,
              productId: lot.productId,
              positionKind: 'LOT_BIN',
            },
            select: { warehouseId: true, binId: true },
          });
          for (const warehouse of [
            ...new Set(positions.map((p) => p.warehouseId)),
          ].sort()) {
            await this.lockBins(
              tx,
              warehouse,
              positions
                .filter((p) => p.warehouseId === warehouse)
                .flatMap((p) => (p.binId ? [p.binId] : [])),
            );
          }
          await tx.$queryRaw`SELECT id FROM product_lots WHERE id=${id}::uuid FOR UPDATE`;
          const current = await tx.productLot.findUniqueOrThrow({
            where: { id },
          });
          assertWorkflowVersion(current.version, input.expectedVersion);
          if (current.status === 'RECALLED')
            throw inventoryError(
              'INVALID_STATE',
              'Lot is already recalled; inspect its recovery exceptions.',
            );
          const holds = await tx.inventoryReservation.findMany({
            where: {
              tenantId: lot.tenantId,
              status: { in: ['ACTIVE', 'PICK_ASSIGNED'] },
              orcaFulfillmentItemLot: { lotId: id },
            },
            orderBy: { id: 'asc' },
            include: {
              orcaFulfillmentItemLot: true,
              fulfillmentOrder: {
                select: {
                  parentOrderId: true,
                  status: true,
                  shipments: { where: { active: true }, select: { id: true } },
                  items: {
                    select: {
                      orcaFulfillmentItemLotFulfillmentItemId: {
                        select: { pickedQty: true },
                      },
                    },
                  },
                  parentOrder: { select: { kind: true } },
                },
              },
            },
          });
          let releasedQty = 0,
            reallocatedQty = 0;
          const recoveryParcels = new Set<string>();
          for (const h of holds) {
            const source = h.orcaFulfillmentItemLot,
              qty = h.qty - h.consumedQty;
            if (!source || !h.stockId || qty <= 0) continue;
            const command = {
              tenantId: lot.tenantId,
              warehouseId: h.warehouseId,
              operationKey: `recall:${id}:${h.id}`,
            };
            const changed = await tx.inventoryStock.updateMany({
              where: {
                id: h.stockId,
                tenantId: lot.tenantId,
                reservedQty: { gte: qty },
              },
              data: {
                reservedQty: { decrement: qty },
                version: { increment: 1 },
              },
            });
            if (changed.count !== 1)
              throw inventoryError(
                'SOURCE_MISMATCH',
                'Recall hold differs from the stock balance.',
              );
            await tx.inventoryReservation.update({
              where: { id: h.id },
              data: {
                status: 'RELEASED',
                reallocationRequiredAt: this.recallClock.now(),
                version: { increment: 1 },
              },
            });
            const after = await tx.inventoryStock.findUniqueOrThrow({
              where: { id: h.stockId },
            });
            await this.ledger(
              tx,
              command,
              context,
              after,
              'RELEASE',
              0,
              -qty,
              'inventory_reservation',
              h.id,
              'release',
            );
            releasedQty += qty;
            if (source.pickedQty === 0 && source.pickWaveId)
              await tx.fulfillmentItemLot.update({
                where: { id: source.id },
                data: { pickWaveId: null, version: { increment: 1 } },
              });
            const unsafe =
              h.consumedQty > 0 ||
              h.fulfillmentOrder.shipments.length > 0 ||
              h.fulfillmentOrder.parentOrder.kind === 'WITHDRAWAL' ||
              h.fulfillmentOrder.items.some((i) =>
                i.orcaFulfillmentItemLotFulfillmentItemId.some(
                  (l) => l.pickedQty > 0,
                ),
              );
            const candidates = unsafe
              ? []
              : await tx.$queryRaw<
                  AllocationCandidate[]
                >`SELECT s.id,s.lot_id AS "lotId",s.bin_id AS "binId",s.available_qty AS "availableQty",l.expires_on::text AS "expiresOn",l.first_received_at AS "firstReceivedAt",p.track_expiry AS "trackExpiry",l.status::text AS "lotStatus",s.stock_state::text AS "stockState",p.min_outbound_days AS "minOutboundDays",(transaction_timestamp() AT TIME ZONE w.time_zone)::date::text AS "localDate",(p.is_active AND p.deleted_at IS NULL AND w.status='ACTIVE' AND w.deleted_at IS NULL AND b.is_active AND z.is_active) AS "activePosition",(z.zone_type='STORAGE') AS "storageZone" FROM inventory_stocks s JOIN product_lots l ON l.id=s.lot_id JOIN products p ON p.id=s.product_id JOIN warehouses w ON w.id=s.warehouse_id JOIN bin_locations b ON b.id=s.bin_id JOIN warehouse_zones z ON z.id=b.zone_id WHERE s.tenant_id=${lot.tenantId}::uuid AND s.product_id=${h.productId}::uuid AND s.warehouse_id=${h.warehouseId}::uuid AND s.position_kind='LOT_BIN' AND s.lot_id<>${id}::uuid AND s.available_qty>0 AND public.orca_stock_pickable(s.id,s.tenant_id,s.warehouse_id) ORDER BY s.id FOR UPDATE OF s FOR SHARE OF l,p`;
            const eligible = candidates.filter(isAllocatable);
            if (
              unsafe ||
              eligible.reduce((n, c) => n + c.availableQty, 0) < qty
            ) {
              await this.exception(
                tx,
                lot.tenantId,
                h.warehouseId,
                h.fulfillmentOrderId,
                input.operationId,
                unsafe ? 'RECALL_RECOVERY' : 'RECALL_STOCK_SHORTAGE',
                id,
              );
              recoveryParcels.add(h.fulfillmentOrderId);
              continue;
            }
            for (const p of planFefo(
              eligible,
              qty,
              eligible[0]?.trackExpiry ?? false,
            )) {
              const stock = await tx.inventoryStock.update({
                where: { id: p.id },
                data: {
                  reservedQty: { increment: p.qty },
                  version: { increment: 1 },
                },
              });
              const allocation = await tx.fulfillmentItemLot.create({
                data: {
                  id: randomUUID(),
                  tenantId: lot.tenantId,
                  warehouseId: h.warehouseId,
                  productId: h.productId,
                  fulfillmentItemId: source.fulfillmentItemId,
                  stockId: p.id,
                  lotId: p.lotId,
                  binId: p.binId,
                  pickWaveId: source.pickWaveId,
                  allocatedQty: p.qty,
                  pickedQty: 0,
                  returnedQty: 0,
                },
              });
              const reservation = await tx.inventoryReservation.create({
                data: {
                  id: randomUUID(),
                  tenantId: lot.tenantId,
                  warehouseId: h.warehouseId,
                  productId: h.productId,
                  fulfillmentOrderId: h.fulfillmentOrderId,
                  stockId: p.id,
                  fulfillmentItemLotId: allocation.id,
                  qty: p.qty,
                  status: h.status,
                  assignedAt: h.assignedAt,
                  expiresAt:
                    h.status === 'ACTIVE'
                      ? new Date(this.recallClock.now().getTime() + 30 * 60000)
                      : null,
                  operationKey: `recall:${h.id}:${p.id}`,
                },
              });
              await this.ledger(
                tx,
                command,
                context,
                stock,
                'RESERVE',
                0,
                p.qty,
                'inventory_reservation',
                reservation.id,
                `reserve:${p.id}`,
              );
              reallocatedQty += p.qty;
            }
          }
          await tx.productLot.update({
            where: { id },
            data: {
              status: 'RECALLED',
              recallReason: input.reason,
              recalledAt: this.recallClock.now(),
              version: { increment: 1 },
            },
          });
          const picked = await tx.fulfillmentItemLot.findMany({
            where: { tenantId: lot.tenantId, lotId: id, pickedQty: { gt: 0 } },
            select: {
              warehouseId: true,
              orcaFulfillmentItem: { select: { fulfillmentOrderId: true } },
            },
          });
          for (const p of picked) {
            await this.exception(
              tx,
              lot.tenantId,
              p.warehouseId,
              p.orcaFulfillmentItem.fulfillmentOrderId,
              input.operationId,
              'RECALL_RECOVERY',
              id,
            );
            recoveryParcels.add(p.orcaFulfillmentItem.fulfillmentOrderId);
          }
          const recoveryCount = recoveryParcels.size;
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                tenantId: lot.tenantId,
                warehouseId: context.warehouseId,
                ownerScope: 'TENANT',
                aggregateType: 'lot',
                aggregateId: id,
                type: 'lot.recalled',
                payload: {
                  version: 1,
                  lotId: id,
                  operationId: input.operationId,
                  releasedQty,
                  reallocatedQty,
                  recoveryCount,
                },
              },
            ],
          });
          return {
            id,
            version: current.version + 1,
            status: 'RECALLED',
            releasedQty,
            reallocatedQty,
            recoveryCount,
          };
        },
      );
    });
    void this.realtime?.publishWakeup('outbox_realtime').catch(() => undefined);
    return result;
  }
  private async exception(
    tx: Prisma.TransactionClient,
    tenantId: string,
    warehouseId: string,
    parcelId: string,
    operationId: string,
    reasonCode: string,
    lotId: string,
  ): Promise<void> {
    const exists = await tx.operationalException.findFirst({
      where: {
        tenantId,
        warehouseId,
        aggregateType: 'recall_parcel',
        aggregateId: parcelId,
        reasonCode,
        status: 'OPEN',
        correlationId: lotId,
      },
    });
    if (!exists)
      await tx.operationalException.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          aggregateType: 'recall_parcel',
          aggregateId: parcelId,
          reasonCode,
          status: 'OPEN',
          correlationId: lotId,
          evidenceRefs: { lotId, operationId },
        },
      });
  }
}
