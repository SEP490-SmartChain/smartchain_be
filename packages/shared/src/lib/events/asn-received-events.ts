import { isEventUtcDate, isEventUuid } from './shipment-events';

export const ASN_RECEIVED_TOPIC = 'asn.received' as const;
export interface AsnReceivedPayloadV1 {
  readonly asnId: string;
  readonly asnCode: string;
  readonly receiptId: string;
  readonly reviewId: string;
  readonly receiptVersion: number;
  readonly receivedQty: number;
  readonly acceptedQty: number;
  readonly quarantinedQty: number;
  readonly rejectedQty: number;
}
export interface AsnReceivedEventV1 {
  readonly eventId: string;
  readonly eventType: typeof ASN_RECEIVED_TOPIC;
  readonly schemaVersion: 1;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly ownerScope: 'TENANT';
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly payload: AsnReceivedPayloadV1;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
export function isAsnReceivedPayloadV1(
  value: unknown,
): value is AsnReceivedPayloadV1 {
  if (!record(value)) return false;
  const fields = [
    'asnId',
    'asnCode',
    'receiptId',
    'reviewId',
    'receiptVersion',
    'receivedQty',
    'acceptedQty',
    'quarantinedQty',
    'rejectedQty',
  ];
  return (
    Object.keys(value).length === fields.length &&
    Object.keys(value).every((key) => fields.includes(key)) &&
    isEventUuid(value['asnId']) &&
    isEventUuid(value['receiptId']) &&
    isEventUuid(value['reviewId']) &&
    typeof value['asnCode'] === 'string' &&
    value['asnCode'].length > 0 &&
    value['asnCode'].length <= 80 &&
    integer(value['receiptVersion']) &&
    value['receiptVersion'] > 0 &&
    integer(value['receivedQty']) &&
    integer(value['acceptedQty']) &&
    integer(value['quarantinedQty']) &&
    integer(value['rejectedQty']) &&
    value['receivedQty'] ===
      value['acceptedQty'] + value['quarantinedQty'] + value['rejectedQty']
  );
}
export function isAsnReceivedEventV1(
  value: unknown,
): value is AsnReceivedEventV1 {
  if (!record(value)) return false;
  const fields = [
    'eventId',
    'eventType',
    'schemaVersion',
    'occurredAt',
    'recordedAt',
    'ownerScope',
    'tenantId',
    'warehouseId',
    'payload',
  ];
  return (
    Object.keys(value).length === fields.length &&
    Object.keys(value).every((key) => fields.includes(key)) &&
    value['eventType'] === ASN_RECEIVED_TOPIC &&
    value['schemaVersion'] === 1 &&
    value['ownerScope'] === 'TENANT' &&
    isEventUuid(value['eventId']) &&
    isEventUuid(value['tenantId']) &&
    isEventUuid(value['warehouseId']) &&
    isEventUtcDate(value['occurredAt']) &&
    isEventUtcDate(value['recordedAt']) &&
    isAsnReceivedPayloadV1(value['payload'])
  );
}
