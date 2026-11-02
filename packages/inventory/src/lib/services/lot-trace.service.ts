import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  assertWorkflowVersion,
  workflowJournal,
  workflowRole,
} from '../domain/workflow-command';
import { inventoryError } from '../domain/inventory-operation.errors';
import type { RecallNotifyDto } from '../dto/return-workflow.dto';
@Injectable()
export class LotTraceService {
  constructor(private readonly db: PrismaService) {}
  async trace(
    kind: 'lot' | 'parcel',
    id: string,
    context: OrcaRlsContext,
    cursor?: string,
  ) {
    if (context.actorScope !== 'PLATFORM' || context.action !== 'trace.read')
      throw inventoryError('FORBIDDEN', 'Scoped trace authority required.');
    return this.db.withOrcaContext(context, async (tx) => {
      await workflowRole(
        tx,
        context,
        kind === 'lot'
          ? ['OPS_DISPATCHER']
          : ['OPS_DISPATCHER', 'WAREHOUSE_MANAGER'],
      );
      const rows = await tx.fulfillmentItemLot.findMany({
        where: {
          warehouseId: context.warehouseId,
          ...(kind === 'lot'
            ? { lotId: id }
            : { orcaFulfillmentItem: { fulfillmentOrderId: id } }),
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        orderBy: { id: 'asc' },
        take: 51,
        select: {
          id: true,
          allocatedQty: true,
          pickedQty: true,
          returnedQty: true,
          lotId: true,
          orcaLot: { select: { lotCode: true, status: true, version: true } },
          orcaProduct: { select: { sku: true } },
          orcaBin: { select: { code: true } },
          orcaPickConfirmationFulfillmentItemLotId: {
            select: {
              id: true,
              qty: true,
              pickedAt: true,
              pickedByPlatformUserId: true,
            },
          },
          orcaFulfillmentItem: {
            select: {
              fulfillmentOrderId: true,
              fulfillmentOrder: {
                select: {
                  parentOrderId: true,
                  status: true,
                  shipments: {
                    where: { direction: 'OUTBOUND' },
                    select: {
                      id: true,
                      trackingNumber: true,
                      deliveredAt: true,
                      status: true,
                    },
                  },
                },
              },
            },
          },
        },
      });
      return {
        items: rows.slice(0, 50).map((l) => ({
          id: l.id,
          lotId: l.lotId,
          lotCode: l.orcaLot.lotCode,
          lotStatus: l.orcaLot.status,
          lotVersion: l.orcaLot.version,
          sku: l.orcaProduct.sku,
          binCode: l.orcaBin.code,
          allocatedQty: l.allocatedQty,
          pickedQty: l.pickedQty,
          returnedQty: l.returnedQty,
          fulfillmentOrderId: l.orcaFulfillmentItem.fulfillmentOrderId,
          orderId: l.orcaFulfillmentItem.fulfillmentOrder.parentOrderId,
          status: l.orcaFulfillmentItem.fulfillmentOrder.status,
          picks: l.orcaPickConfirmationFulfillmentItemLotId.map((p) => ({
            id: p.id,
            qty: p.qty,
            pickedAt: p.pickedAt.toISOString(),
            pickerId: p.pickedByPlatformUserId,
          })),
          shipments: l.orcaFulfillmentItem.fulfillmentOrder.shipments.map(
            (s) => ({
              ...s,
              deliveredAt: s.deliveredAt?.toISOString() ?? null,
            }),
          ),
        })),
        nextCursor: rows.length > 50 ? rows[49]?.id : null,
      };
    });
  }
  async affected(lotId: string, context: OrcaRlsContext, cursor?: string) {
    if (context.actorScope !== 'PLATFORM' || context.action !== 'trace.read')
      throw inventoryError('FORBIDDEN', 'Recall-authorized export required.');
    return this.db.withOrcaContext(context, async (tx) => {
      await workflowRole(tx, context, ['OPS_DISPATCHER']);
      // This dedicated projection deliberately masks contact data; no financial columns enter memory.
      const rows = await tx.$queryRaw<
        {
          id: string;
          orderId: string;
          parcelId: string;
          name: string;
          phone: string;
          qty: number;
        }[]
      >`SELECT l.id,f.parent_order_id AS "orderId",f.id AS "parcelId",left(o.recipient_name,1)||'***' AS name,repeat('*',greatest(length(o.recipient_phone)-3,0))||right(o.recipient_phone,3) AS phone,(l.picked_qty-l.returned_qty) AS qty FROM fulfillment_item_lots l JOIN fulfillment_order_items i ON i.id=l.fulfillment_item_id JOIN fulfillment_orders f ON f.id=i.fulfillment_order_id JOIN orders o ON o.id=f.parent_order_id WHERE l.lot_id=${lotId}::uuid AND l.warehouse_id=${context.warehouseId}::uuid AND l.picked_qty>l.returned_qty AND (${cursor ?? null}::uuid IS NULL OR l.id>${cursor ?? null}::uuid) AND EXISTS(SELECT 1 FROM shipments s WHERE s.fulfillment_order_id=f.id AND s.direction='OUTBOUND' AND s.delivered_at IS NOT NULL) ORDER BY l.id LIMIT 51`;
      await tx.outboxEvent.createMany({
        data: [
          {
            id: randomUUID(),
            ownerScope: 'PLATFORM',
            tenantId: null,
            warehouseId: context.warehouseId,
            aggregateType: 'recall_export',
            aggregateId: lotId,
            type: 'recall.exported',
            payload: {
              version: 1,
              actorId: context.platformUserId,
              warehouseId: context.warehouseId,
              cursor: cursor ?? null,
              rowIds: rows.slice(0, 50).map((r) => r.id),
            },
          },
        ],
      });
      return {
        items: rows.slice(0, 50),
        nextCursor: rows.length > 50 ? rows[49]?.id : null,
      };
    });
  }
  async notify(lotId: string, input: RecallNotifyDto, context: OrcaRlsContext) {
    if (context.actorScope !== 'PLATFORM' || context.action !== 'recall.update')
      throw inventoryError(
        'FORBIDDEN',
        'Scoped Ops notification authority required.',
      );
    return this.db.withOrcaContext(context, async (tx) => {
      await workflowRole(tx, context, ['OPS_DISPATCHER']);
      await tx.$queryRaw`SELECT id FROM product_lots WHERE id=${lotId}::uuid FOR SHARE`;
      const lot = await tx.productLot.findUnique({ where: { id: lotId } });
      if (!lot || lot.status !== 'RECALLED')
        throw inventoryError('INVALID_STATE', 'A recalled lot is required.');
      return workflowJournal(
        tx,
        context,
        lot.tenantId,
        context.warehouseId ?? '',
        'recall.notify',
        { ...input, lotId },
        async () => {
          assertWorkflowVersion(lot.version, input.expectedVersion);
          const rows = await tx.$queryRaw<
            { parcelId: string; orderId: string; qty: number }[]
          >`SELECT f.id AS "parcelId",f.parent_order_id AS "orderId",sum(l.picked_qty-l.returned_qty)::integer AS qty FROM fulfillment_item_lots l JOIN fulfillment_order_items i ON i.id=l.fulfillment_item_id JOIN fulfillment_orders f ON f.id=i.fulfillment_order_id WHERE l.lot_id=${lotId}::uuid AND l.warehouse_id=${context.warehouseId}::uuid AND l.picked_qty>l.returned_qty AND (${input.cursor ?? null}::uuid IS NULL OR f.id>${input.cursor ?? null}::uuid) AND EXISTS(SELECT 1 FROM shipments s WHERE s.fulfillment_order_id=f.id AND s.direction='OUTBOUND' AND s.delivered_at IS NOT NULL) GROUP BY f.id,f.parent_order_id ORDER BY f.id LIMIT 51`;
          let created = 0;
          for (const row of rows.slice(0, 50)) {
            const hash = createHash('md5')
              .update(`recall-notice:${lotId}:${row.parcelId}`)
              .digest('hex');
            const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`;
            const inserted = await tx.outboxEvent.createMany({
              data: [
                {
                  id,
                  tenantId: lot.tenantId,
                  warehouseId: context.warehouseId,
                  ownerScope: 'TENANT',
                  aggregateType: 'recall_notification',
                  aggregateId: row.parcelId,
                  type: 'recall.customer_notification',
                  payload: { lotId, ...row },
                },
              ],
              skipDuplicates: true,
            });
            created += inserted.count;
          }
          return {
            queued: created,
            examined: rows.slice(0, 50).length,
            nextCursor: rows.length > 50 ? rows[49]?.parcelId : null,
          };
        },
      );
    });
  }
}
