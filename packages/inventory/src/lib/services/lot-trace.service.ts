import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { RealtimeEventBusPort } from '@orca/shared';
import {
  Prisma,
  type FulfillmentOrderStatus,
  type LotStatus,
} from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  assertWorkflowVersion,
  workflowJournal,
  workflowRole,
} from '../domain/workflow-command';
import { inventoryError } from '../domain/inventory-operation.errors';
import type { RecallNotifyDto } from '../dto/return-workflow.dto';
type TracePickRow = {
  readonly id: string;
  readonly qty: number;
  readonly pickedAt: string;
  readonly pickerId: string;
};
type TraceShipmentRow = {
  readonly id: string;
  readonly trackingNumber: string | null;
  readonly deliveredAt: string | null;
  readonly status: string;
};
type TraceQueryRow = {
  readonly id: string;
  readonly lot_id: string;
  readonly lot_code: string;
  readonly lot_status: LotStatus;
  readonly lot_version: number;
  readonly sku: string;
  readonly bin_code: string;
  readonly allocated_qty: number;
  readonly picked_qty: number;
  readonly returned_qty: number;
  readonly fulfillment_order_id: string;
  readonly order_id: string;
  readonly order_status: FulfillmentOrderStatus;
  readonly picks: unknown;
  readonly shipments: unknown;
};

function invalidTraceProjection(): never {
  throw inventoryError(
    'SOURCE_MISMATCH',
    'Trace projection is inconsistent with its provenance.',
  );
}

function isTraceRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredString(
  record: Readonly<Record<string, unknown>>,
  key: string,
): string {
  const value = record[key];
  if (typeof value !== 'string') return invalidTraceProjection();
  return value;
}

function requiredNumber(
  record: Readonly<Record<string, unknown>>,
  key: string,
): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value))
    return invalidTraceProjection();
  return value;
}

function nullableString(
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | null {
  const value = record[key];
  if (value !== null && typeof value !== 'string')
    return invalidTraceProjection();
  return value;
}

/** Narrow the json_agg projection without trusting DB bytes blindly. */
function tracePicks(value: unknown): TracePickRow[] {
  if (!Array.isArray(value)) return invalidTraceProjection();
  return value.map((entry) => {
    if (!isTraceRecord(entry)) return invalidTraceProjection();
    return {
      id: requiredString(entry, 'id'),
      qty: requiredNumber(entry, 'qty'),
      pickedAt: requiredString(entry, 'pickedAt'),
      pickerId: requiredString(entry, 'pickerId'),
    };
  });
}

function traceShipments(value: unknown): TraceShipmentRow[] {
  if (!Array.isArray(value)) return invalidTraceProjection();
  return value.map((entry) => {
    if (!isTraceRecord(entry)) return invalidTraceProjection();
    return {
      id: requiredString(entry, 'id'),
      trackingNumber: nullableString(entry, 'trackingNumber'),
      deliveredAt: nullableString(entry, 'deliveredAt'),
      status: requiredString(entry, 'status'),
    };
  });
}

@Injectable()
export class LotTraceService {
  constructor(
    private readonly db: PrismaService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  async trace(
    kind: 'lot' | 'parcel',
    id: string,
    context: OrcaRlsContext,
    cursor?: string,
  ) {
    if (context.actorScope !== 'PLATFORM' || context.action !== 'trace.read')
      throw inventoryError('FORBIDDEN', 'Scoped trace authority required.');
    if (!context.warehouseId)
      throw inventoryError('WAREHOUSE_REQUIRED', 'Warehouse scope required.');
    const rows = await this.db.withOrcaContext(context, async (tx) => {
      await workflowRole(
        tx,
        context,
        kind === 'lot'
          ? ['OPS_DISPATCHER']
          : ['OPS_DISPATCHER', 'WAREHOUSE_MANAGER'],
      );
      // One joined projection instead of nested relation loading: the 10k-row measurement
      // showed per-page relation queries + repeated RLS evaluation dominated the NFR budget.
      const scope =
        kind === 'lot'
          ? Prisma.sql`l.lot_id=${id}::uuid`
          : Prisma.sql`f.id=${id}::uuid`;
      const afterCursor = cursor
        ? Prisma.sql`AND l.id>${cursor}::uuid`
        : Prisma.empty;
      return tx.$queryRaw<TraceQueryRow[]>(Prisma.sql`
        SELECT l.id, l.lot_id, lot.lot_code, lot.status::text AS lot_status,
         lot.version AS lot_version, p.sku, b.code AS bin_code,
         l.allocated_qty, l.picked_qty, l.returned_qty,
         f.id AS fulfillment_order_id, f.parent_order_id AS order_id,
         f.status::text AS order_status,
         COALESCE((SELECT json_agg(json_build_object(
           'id', pc.id, 'qty', pc.qty,
           'pickedAt', to_char(pc.picked_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'pickerId', pc.picked_by_platform_user_id) ORDER BY pc.picked_at, pc.id)
          FROM pick_confirmations pc
          WHERE pc.tenant_id=l.tenant_id AND pc.fulfillment_item_lot_id=l.id
           AND pc.warehouse_id=l.warehouse_id), '[]'::json) AS picks,
         COALESCE((SELECT json_agg(json_build_object(
           'id', s.id, 'trackingNumber', s.tracking_number,
           'deliveredAt', CASE WHEN s.delivered_at IS NULL THEN NULL ELSE
             to_char(s.delivered_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
           'status', s.status) ORDER BY s.created_at, s.id)
          FROM shipments s
          WHERE s.tenant_id=l.tenant_id AND s.fulfillment_order_id=f.id
           AND s.direction='OUTBOUND'), '[]'::json) AS shipments
        FROM fulfillment_item_lots l
        JOIN product_lots lot ON lot.id=l.lot_id
        JOIN products p ON p.id=l.product_id
        JOIN bin_locations b ON b.id=l.bin_id
        JOIN fulfillment_order_items i ON i.id=l.fulfillment_item_id
        JOIN fulfillment_orders f ON f.id=i.fulfillment_order_id
        WHERE l.warehouse_id=${context.warehouseId}::uuid
         AND ${scope} ${afterCursor}
        ORDER BY l.id ASC LIMIT 51`);
    });
    return {
      items: rows.slice(0, 50).map((l) => ({
        id: l.id,
        lotId: l.lot_id,
        lotCode: l.lot_code,
        lotStatus: l.lot_status,
        lotVersion: l.lot_version,
        sku: l.sku,
        binCode: l.bin_code,
        allocatedQty: l.allocated_qty,
        pickedQty: l.picked_qty,
        returnedQty: l.returned_qty,
        fulfillmentOrderId: l.fulfillment_order_id,
        orderId: l.order_id,
        status: l.order_status,
        picks: tracePicks(l.picks),
        // Key order keeps the frozen wire declaration stable.
        shipments: traceShipments(l.shipments).map((shipment) => ({
          deliveredAt: shipment.deliveredAt,
          id: shipment.id,
          status: shipment.status,
          trackingNumber: shipment.trackingNumber,
        })),
      })),
      nextCursor: rows.length > 50 ? (rows[49]?.id ?? null) : null,
    };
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
        nextCursor: rows.length > 50 ? (rows[49]?.id ?? null) : null,
      };
    });
  }
  async notify(lotId: string, input: RecallNotifyDto, context: OrcaRlsContext) {
    if (context.actorScope !== 'PLATFORM' || context.action !== 'recall.update')
      throw inventoryError(
        'FORBIDDEN',
        'Scoped Ops notification authority required.',
      );
    const result = await this.db.withOrcaContext(context, async (tx) => {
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
            nextCursor: rows.length > 50 ? (rows[49]?.parcelId ?? null) : null,
          };
        },
      );
    });
    if (result.queued > 0) {
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
    }
    return result;
  }
}
