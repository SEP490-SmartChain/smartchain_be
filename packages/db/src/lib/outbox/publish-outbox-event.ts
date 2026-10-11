import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

import {
  ApplicationError,
  isEventUtcDate,
  isEventUuid,
  validateShipmentEventPayload,
  type ShipmentEventTopic,
  type ShipmentEventPayloadV1,
  type ShipmentEventV1,
} from '@smartchain/shared';

export interface PublishOutboxEventInput {
  readonly eventId?: string;
  readonly topic: ShipmentEventTopic;
  readonly schemaVersion: 1;
  readonly occurredAt: string;
  readonly payload: ShipmentEventPayloadV1;
}

/** Caller-owned transaction: context comes from transaction-local RLS settings. */
export async function publishOutboxEvent(
  tx: Prisma.TransactionClient,
  input: PublishOutboxEventInput,
  recordedAt: Date = new Date(),
): Promise<ShipmentEventV1> {
  validateShipmentEventPayload(input.topic, input.schemaVersion, input.payload);
  const eventId = input.eventId ?? randomUUID();
  if (
    !isEventUuid(eventId) ||
    !isEventUtcDate(input.occurredAt) ||
    !Number.isFinite(recordedAt.getTime())
  ) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'OUTBOX.INVALID_EVENT',
      message: 'Invalid event identity or timestamp.',
    });
  }
  const contexts = await tx.$queryRaw<
    Array<{
      scope: string | null;
      tenant: string | null;
      warehouse: string | null;
    }>
  >`
    SELECT current_setting('app.actor_scope', true) AS scope,
      nullif(current_setting('app.current_tenant', true), '') AS tenant,
      nullif(current_setting('app.warehouse', true), '') AS warehouse`;
  const context = contexts[0];
  // Seller events can be emitted by an authenticated platform actor for its scoped seller.
  if (
    !context ||
    !['TENANT', 'PLATFORM'].includes(context.scope ?? '') ||
    !isEventUuid(context.tenant) ||
    !isEventUuid(context.warehouse)
  ) {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'OUTBOX.INVALID_CONTEXT',
      message:
        'Shipment events require an authenticated seller and warehouse context.',
    });
  }
  const statuses = await tx.standardShipmentStatus.findMany({
    where: {
      code: { in: [input.payload.previousStatus, input.payload.status] },
    },
    select: { code: true },
  });
  if (statuses.length !== 2)
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'OUTBOX.UNKNOWN_STATUS',
      message: 'Shipment event statuses must exist in StandardShipmentStatus.',
    });
  const event: ShipmentEventV1 = {
    eventId,
    eventType: input.topic,
    schemaVersion: 1,
    occurredAt: input.occurredAt,
    recordedAt: recordedAt.toISOString(),
    ownerScope: 'TENANT',
    tenantId: context.tenant,
    warehouseId: context.warehouse,
    payload: input.payload,
  };
  const json = JSON.stringify(event);
  if (Buffer.byteLength(json, 'utf8') > 65536) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'OUTBOX.PAYLOAD_TOO_LARGE',
      message: 'Event exceeds 64 KiB.',
    });
  }
  // No RETURNING: producer RLS grants INSERT, not SELECT, on outbox_events.
  await tx.outboxEvent.createMany({
    data: [
      {
        id: eventId,
        tenantId: context.tenant,
        warehouseId: context.warehouse,
        ownerScope: 'TENANT',
        aggregateType: 'shipment',
        aggregateId: input.payload.shipmentId,
        type: input.topic,
        schemaVersion: 1,
        payload: JSON.parse(json) as Prisma.InputJsonValue,
      },
    ],
  });
  return event;
}
