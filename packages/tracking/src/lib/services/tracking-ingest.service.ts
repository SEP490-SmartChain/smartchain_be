import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import {
  RealtimeEventBusPort,
  validateShipmentEventPayload,
  type ShipmentEventPayloadV1,
  type ShipmentEventTopic,
  type ShipmentEventV1,
} from '@orca/shared';

import {
  decideTransition,
  entersReturnFlow,
  isStandardShipmentStatus,
  type StandardShipmentStatus,
} from '../domain/shipment-status';

export const TRACKING_INGEST_JOB = 'tracking_ingest';
const MAX_ATTEMPTS = 8;
const LEASE_SECONDS = 120;
/** Carrier progress that proves the parcel left the warehouse. */
const CARRIER_PICKUP_STATUSES: ReadonlySet<string> = new Set([
  'PICKED_UP',
  'IN_TRANSIT',
  'DELIVERED',
]);
/** Parcel status before the warehouse signs the carrier handover. */
const PRE_HANDOVER_PARCEL_STATUS = 'LABEL_CREATED';
export const HANDOVER_MISMATCH_REASON =
  'HANDOVER.CARRIER_PICKUP_BEFORE_CONFIRMATION';

interface ReceiptRow {
  readonly id: string;
  readonly carrier_code: string;
  readonly raw_code: string;
  readonly event_time: Date;
  readonly mapping_kind: 'STATUS' | 'INFORMATIONAL' | 'UNMAPPED';
  readonly mapped_status: string | null;
  readonly dedupe_key: string;
  readonly attempts: number;
}

interface ShipmentRow {
  readonly shipment_id: string;
  readonly status: string;
  readonly last_event_at: Date | null;
  readonly tenant_id: string;
  readonly warehouse_id: string;
  readonly fulfillment_order_id: string;
  readonly order_id: string;
}

export type IngestOutcome =
  | 'IDLE'
  | 'APPLIED'
  | 'RECORDED'
  | 'DUPLICATE'
  | 'CONFLICT'
  | 'DEFERRED'
  | 'FAILED';

export interface BuildEventsInput {
  readonly receiptId: string;
  readonly carrierCode: string;
  readonly externalEventId: string;
  readonly eventTime: Date;
  readonly from: StandardShipmentStatus;
  readonly to: StandardShipmentStatus;
  readonly shipment: {
    readonly id: string;
    readonly tenantId: string;
    readonly warehouseId: string;
    readonly fulfillmentOrderId: string;
    readonly orderId: string;
  };
  readonly reason: string | null;
  readonly now?: Date;
}

/** Closed-contract shipment events (`@orca/shared`); `shipment.returned` is emitted once per return flow. */
export function buildShipmentEvents(
  input: BuildEventsInput,
): ShipmentEventV1[] {
  const topics: ShipmentEventTopic[] = ['shipment.status_changed'];
  if (entersReturnFlow(input.from, input.to)) topics.push('shipment.returned');
  const recordedAt = (input.now ?? new Date()).toISOString();
  return topics.map((topic) => {
    const payload: ShipmentEventPayloadV1 = {
      shipmentId: input.shipment.id,
      fulfillmentOrderId: input.shipment.fulfillmentOrderId,
      orderId: input.shipment.orderId,
      carrierCode: input.carrierCode,
      externalEventId: input.externalEventId,
      eventTime: input.eventTime.toISOString(),
      previousStatus: input.from,
      status: input.to,
      correlationId: input.receiptId,
      ...(topic === 'shipment.returned' && input.reason
        ? { returnReason: input.reason.slice(0, 200) }
        : {}),
    };
    validateShipmentEventPayload(topic, 1, payload);
    return {
      eventId: randomUUID(),
      eventType: topic,
      schemaVersion: 1,
      occurredAt: payload.eventTime,
      recordedAt,
      ownerScope: 'TENANT',
      tenantId: input.shipment.tenantId,
      warehouseId: input.shipment.warehouseId,
      payload,
    };
  });
}

/**
 * Worker side of SS-1266. Each step runs in its own transaction and scope (claim, find, apply, close).
 * Safe to repeat: the apply function is idempotent on (shipment, dedupe key), so a crash between apply and
 * close only leads to a DUPLICATE result on the next pass.
 */
@Injectable()
export class TrackingIngestService {
  private readonly logger = new Logger(TrackingIngestService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async processOne(): Promise<IngestOutcome> {
    const receipt = await this.claim();
    if (!receipt) return 'IDLE';
    try {
      return await this.handle(receipt);
    } catch (error) {
      const code =
        error instanceof Error && /^[A-Z0-9_.]{1,100}$/.test(error.message)
          ? error.message
          : 'TRACKING.INGEST_FAILED';
      this.logger.warn({
        event: 'tracking_ingest_failed',
        receiptId: receipt.id,
        code,
      });
      await this.defer(receipt, code);
      return 'FAILED';
    }
  }

  private async claim(): Promise<ReceiptRow | null> {
    const candidates = await this.prisma.withSystemJobContext(
      TRACKING_INGEST_JOB,
      'carrier_webhook.read',
      (tx) =>
        tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM carrier_webhook_receipts
          WHERE status='RECEIVED' AND available_at<=now() ORDER BY received_at LIMIT 1`,
    );
    const id = candidates[0]?.id;
    if (!id) return null;
    // Lease: concurrent workers skip a claimed receipt until the lease expires.
    const rows = await this.prisma.withSystemJobContext(
      TRACKING_INGEST_JOB,
      'carrier_webhook.update',
      (tx) =>
        tx.$queryRaw<ReceiptRow[]>`
          UPDATE carrier_webhook_receipts
          SET available_at=now()+make_interval(secs=>${LEASE_SECONDS}::integer)
          WHERE id=${id}::uuid AND status='RECEIVED' AND available_at<=now()
          RETURNING id,carrier_code,raw_code,event_time,mapping_kind,mapped_status,dedupe_key,attempts`,
      { jobId: id },
    );
    return rows[0] ?? null;
  }

  private async handle(receipt: ReceiptRow): Promise<IngestOutcome> {
    const shipments = await this.prisma.withSystemJobContext(
      TRACKING_INGEST_JOB,
      'shipment.read',
      (tx) =>
        tx.$queryRaw<
          ShipmentRow[]
        >`SELECT * FROM orca_tracking_find_shipment(${receipt.id}::uuid)`,
      { jobId: receipt.id },
    );
    const shipment = shipments[0];
    // The callback can arrive before the booking transaction is visible; retry with backoff.
    if (!shipment)
      return this.deferOutcome(receipt, 'TRACKING.SHIPMENT_NOT_FOUND');
    if (!isStandardShipmentStatus(shipment.status))
      return this.deferOutcome(receipt, 'TRACKING.SHIPMENT_NOT_TRACKABLE');
    const current = shipment.status;

    let apply = false;
    let ignoreReason: string | null = null;
    let to: StandardShipmentStatus | null = null;
    if (receipt.mapping_kind !== 'STATUS' || !receipt.mapped_status) {
      ignoreReason = receipt.mapping_kind;
    } else if (!isStandardShipmentStatus(receipt.mapped_status)) {
      ignoreReason = 'UNMAPPED';
    } else {
      to = receipt.mapped_status;
      const decision = decideTransition({
        current,
        next: to,
        eventTime: receipt.event_time,
        lastEventAt: shipment.last_event_at,
      });
      if (decision.apply) apply = true;
      else ignoreReason = decision.reason;
    }
    const events =
      apply && to
        ? buildShipmentEvents({
            receiptId: receipt.id,
            carrierCode: receipt.carrier_code,
            externalEventId: receipt.dedupe_key,
            eventTime: receipt.event_time,
            from: current,
            to,
            shipment: {
              id: shipment.shipment_id,
              tenantId: shipment.tenant_id,
              warehouseId: shipment.warehouse_id,
              fulfillmentOrderId: shipment.fulfillment_order_id,
              orderId: shipment.order_id,
            },
            reason: null,
          })
        : [];
    const eventsJson = JSON.stringify(events);
    const rows = await this.prisma.withSystemJobContext(
      TRACKING_INGEST_JOB,
      'shipment.update',
      (tx) =>
        tx.$queryRaw<Array<{ result: string }>>`
          SELECT orca_tracking_apply_event(${receipt.id}::uuid,${shipment.shipment_id}::uuid,${current},${apply},${ignoreReason},${eventsJson}::jsonb) AS result`,
      { jobId: receipt.id },
    );
    const result = rows[0]?.result;
    if (result === 'CONFLICT') {
      // Another worker advanced the shipment; decide again on the next pass.
      await this.release(receipt);
      return 'CONFLICT';
    }
    if (result === 'RECEIPT_CLOSED') return 'DUPLICATE';
    if (!result || !['APPLIED', 'RECORDED', 'DUPLICATE'].includes(result))
      throw new Error('TRACKING.APPLY_RESULT_INVALID');
    if (result === 'APPLIED' && to && CARRIER_PICKUP_STATUSES.has(to))
      await this.recordHandoverMismatch(shipment, receipt.id, to);
    if (result === 'APPLIED' && events.length > 0) {
      for (const evt of events) {
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `${evt.eventType}:${evt.eventId}`,
            topic: evt.eventType,
            tenantId: evt.tenantId,
            warehouseId: evt.warehouseId,
            payload: { ...evt.payload },
          })
          .catch(() => undefined);
      }
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
    }
    // The apply transaction also creates the operational exception for unmapped/invalid transitions.
    await this.close(
      receipt,
      ignoreReason === 'UNMAPPED'
        ? 'UNMAPPED_STATUS'
        : (ignoreReason ?? result),
    );
    return result as IngestOutcome;
  }

  /**
   * The carrier reports the parcel moving while the warehouse has not signed the handover.
   * The shipment still advances (carrier truth); the warehouse record is not forced to
   * HANDED_OVER. An Ops exception keeps the mismatch visible. sourceKey makes retries idempotent.
   */
  private recordHandoverMismatch(
    shipment: ShipmentRow,
    receiptId: string,
    carrierStatus: string,
  ): Promise<void> {
    return this.prisma.withSystemJobContext(
      TRACKING_INGEST_JOB,
      'operational_exception.create',
      async (tx) => {
        const parcel = await tx.fulfillmentOrder.findFirst({
          where: {
            id: shipment.fulfillment_order_id,
            tenantId: shipment.tenant_id,
          },
          select: { status: true },
        });
        if (parcel?.status !== PRE_HANDOVER_PARCEL_STATUS) return;
        await tx.operationalException.upsert({
          where: { sourceKey: `handover-mismatch:${shipment.shipment_id}` },
          create: {
            tenantId: shipment.tenant_id,
            warehouseId: shipment.warehouse_id,
            orderId: shipment.order_id,
            aggregateType: 'shipment',
            aggregateId: shipment.shipment_id,
            reasonCode: HANDOVER_MISMATCH_REASON,
            status: 'OPEN',
            sourceKey: `handover-mismatch:${shipment.shipment_id}`,
            correlationId: shipment.shipment_id,
            evidenceRefs: {
              shipmentId: shipment.shipment_id,
              fulfillmentOrderId: shipment.fulfillment_order_id,
              carrierStatus,
              receiptId,
            },
          },
          update: {},
        });
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `handover-mismatch:${shipment.shipment_id}`,
            topic: 'handover.carrier_pickup_mismatch',
            warehouseId: shipment.warehouse_id,
            payload: {
              shipmentId: shipment.shipment_id,
              fulfillmentOrderId: shipment.fulfillment_order_id,
              carrierStatus,
            },
          })
          .catch(() => undefined);
      },
      { jobId: receiptId },
    );
  }

  private close(receipt: ReceiptRow, result: string): Promise<void> {
    return this.prisma.withSystemJobContext(
      TRACKING_INGEST_JOB,
      'carrier_webhook.update',
      async (tx) => {
        await tx.carrierWebhookReceipt.update({
          where: { id: receipt.id },
          data: {
            status: 'PROCESSED',
            processedAt: new Date(),
            result,
            lastError: null,
          },
        });
      },
      { jobId: receipt.id },
    );
  }

  private release(receipt: ReceiptRow): Promise<void> {
    return this.prisma.withSystemJobContext(
      TRACKING_INGEST_JOB,
      'carrier_webhook.update',
      async (tx) => {
        await tx.carrierWebhookReceipt.update({
          where: { id: receipt.id },
          data: { availableAt: new Date() },
        });
      },
      { jobId: receipt.id },
    );
  }

  private async deferOutcome(
    receipt: ReceiptRow,
    code: string,
  ): Promise<IngestOutcome> {
    await this.defer(receipt, code);
    return 'DEFERRED';
  }

  private defer(receipt: ReceiptRow, code: string): Promise<void> {
    const exhausted = receipt.attempts + 1 >= MAX_ATTEMPTS;
    const delayMs = Math.min(
      300_000,
      5_000 * 2 ** Math.min(receipt.attempts, 6),
    );
    return this.prisma.withSystemJobContext(
      TRACKING_INGEST_JOB,
      'carrier_webhook.update',
      async (tx: Prisma.TransactionClient) => {
        await tx.carrierWebhookReceipt.update({
          where: { id: receipt.id },
          data: {
            attempts: { increment: 1 },
            availableAt: new Date(Date.now() + delayMs),
            status: exhausted ? 'FAILED' : 'RECEIVED',
            lastError: code,
            ...(exhausted ? { processedAt: new Date(), result: code } : {}),
          },
        });
      },
      { jobId: receipt.id },
    );
  }
}
