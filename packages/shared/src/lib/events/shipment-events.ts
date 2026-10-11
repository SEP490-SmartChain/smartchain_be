import { ApplicationError } from '../errors';
import type { DomainEvent } from './index';

export const SHIPMENT_EVENT_TOPICS = [
  'shipment.status_changed',
  'shipment.returned',
] as const;
export type ShipmentEventTopic = (typeof SHIPMENT_EVENT_TOPICS)[number];

export interface ShipmentEventPayloadV1 {
  readonly shipmentId: string;
  readonly fulfillmentOrderId: string;
  readonly orderId: string;
  readonly carrierCode: string;
  readonly externalEventId: string;
  readonly eventTime: string;
  readonly previousStatus: string;
  readonly status: string;
  readonly correlationId: string;
  readonly causationId?: string;
  readonly returnOrderId?: string;
  readonly returnReason?: string;
}

export interface ShipmentEventV1 extends DomainEvent<ShipmentEventPayloadV1> {
  readonly eventType: ShipmentEventTopic;
  readonly schemaVersion: 1;
  readonly recordedAt: string;
  readonly ownerScope: 'TENANT';
  readonly warehouseId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTC_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const FIELDS = new Set([
  'shipmentId',
  'fulfillmentOrderId',
  'orderId',
  'carrierCode',
  'externalEventId',
  'eventTime',
  'previousStatus',
  'status',
  'correlationId',
  'causationId',
  'returnOrderId',
  'returnReason',
]);

export function isEventUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export function isEventUtcDate(value: unknown): value is string {
  if (typeof value !== 'string' || !UTC_DATE.test(value)) return false;
  const date = new Date(value);
  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 19) === value.slice(0, 19)
  );
}

export function isShipmentEventTopic(
  value: unknown,
): value is ShipmentEventTopic {
  return SHIPMENT_EVENT_TOPICS.some((topic) => topic === value);
}

/** Closed payload projection: no recipient, financial or credential fields. */
export function isShipmentEventPayloadV1(
  value: unknown,
): value is ShipmentEventPayloadV1 {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false;
  const p = value as Record<string, unknown>;
  if (Object.keys(p).some((key) => !FIELDS.has(key))) return false;
  for (const key of ['shipmentId', 'fulfillmentOrderId', 'orderId']) {
    if (!isEventUuid(p[key])) return false;
  }
  for (const key of [
    'carrierCode',
    'externalEventId',
    'previousStatus',
    'status',
    'correlationId',
  ]) {
    if (
      typeof p[key] !== 'string' ||
      p[key].trim().length === 0 ||
      p[key].length > 200
    )
      return false;
  }
  if (!isEventUtcDate(p['eventTime']) || p['previousStatus'] === p['status'])
    return false;
  if (p['returnOrderId'] !== undefined && !isEventUuid(p['returnOrderId']))
    return false;
  for (const key of ['causationId', 'returnReason']) {
    if (
      p[key] !== undefined &&
      (typeof p[key] !== 'string' || p[key].length === 0 || p[key].length > 200)
    )
      return false;
  }
  return true;
}

export function validateShipmentEventPayload(
  topic: unknown,
  version: unknown,
  value: unknown,
): asserts value is ShipmentEventPayloadV1 {
  if (
    !isShipmentEventTopic(topic) ||
    version !== 1 ||
    !isShipmentEventPayloadV1(value)
  ) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'OUTBOX.INVALID_EVENT',
      message: 'Invalid shipment event topic, schema version or payload.',
    });
  }
  if (
    topic === 'shipment.status_changed' &&
    (value.returnOrderId !== undefined || value.returnReason !== undefined)
  ) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'OUTBOX.INVALID_EVENT',
      message: 'Return fields require the shipment.returned topic.',
    });
  }
}

export function isShipmentEventV1(value: unknown): value is ShipmentEventV1 {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false;
  const e = value as Record<string, unknown>;
  const allowed = new Set([
    'eventId',
    'eventType',
    'schemaVersion',
    'occurredAt',
    'recordedAt',
    'ownerScope',
    'tenantId',
    'warehouseId',
    'payload',
  ]);
  return (
    Object.keys(e).every((key) => allowed.has(key)) &&
    isEventUuid(e['eventId']) &&
    isEventUuid(e['tenantId']) &&
    isEventUuid(e['warehouseId']) &&
    isShipmentEventTopic(e['eventType']) &&
    e['schemaVersion'] === 1 &&
    e['ownerScope'] === 'TENANT' &&
    isEventUtcDate(e['occurredAt']) &&
    isEventUtcDate(e['recordedAt']) &&
    isShipmentEventPayloadV1(e['payload']) &&
    (e['eventType'] !== 'shipment.status_changed' ||
      (e['payload'].returnOrderId === undefined &&
        e['payload'].returnReason === undefined))
  );
}

/** Producer guard; the tracking use case still owns allowed state transitions. */
export function shouldPublishShipmentChange(
  lastEventTime: string | null,
  incomingEventTime: string,
  isDuplicate: boolean,
): boolean {
  return (
    !isDuplicate &&
    isEventUtcDate(incomingEventTime) &&
    (lastEventTime === null ||
      (isEventUtcDate(lastEventTime) &&
        Date.parse(incomingEventTime) > Date.parse(lastEventTime)))
  );
}
