import { isEventUtcDate, isEventUuid } from './shipment-events';
export const RETURN_NOTICE_TOPICS = [
  'return.requested',
  'return.expected',
  'return.disposition_reminded',
  'return.reverse_booked',
  'return.tracking_changed',
  'lot.recalled',
  'recall.customer_notification',
] as const;
export type ReturnNoticeTopic = (typeof RETURN_NOTICE_TOPICS)[number];
export interface ReturnNoticeEventV1 {
  readonly eventId: string;
  readonly eventType: ReturnNoticeTopic;
  readonly schemaVersion: 1;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly ownerScope: 'TENANT';
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly payload: Record<string, unknown>;
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
export function isReturnNoticeEventV1(v: unknown): v is ReturnNoticeEventV1 {
  if (
    !record(v) ||
    Object.keys(v).sort().join(',') !==
      [
        'eventId',
        'eventType',
        'schemaVersion',
        'occurredAt',
        'recordedAt',
        'ownerScope',
        'tenantId',
        'warehouseId',
        'payload',
      ]
        .sort()
        .join(',') ||
    !RETURN_NOTICE_TOPICS.some((t) => t === v['eventType']) ||
    v['schemaVersion'] !== 1 ||
    v['ownerScope'] !== 'TENANT' ||
    !['eventId', 'tenantId', 'warehouseId'].every((k) => isEventUuid(v[k])) ||
    !isEventUtcDate(v['occurredAt']) ||
    !isEventUtcDate(v['recordedAt']) ||
    !record(v['payload'])
  )
    return false;
  const p = v['payload'];
  const fields: Record<string, readonly string[]> = {
    'return.requested': ['returnOrderId'],
    'return.expected': ['returnOrderId'],
    'return.disposition_reminded': ['returnOrderId', 'lineId', 'week'],
    'return.reverse_booked': ['returnOrderId', 'shipmentId', 'trackingNumber'],
    'return.tracking_changed': [
      'returnOrderId',
      'shipmentId',
      'status',
      'eventTime',
    ],
    'lot.recalled': [
      'lotId',
      'operationId',
      'releasedQty',
      'reallocatedQty',
      'recoveryCount',
    ],
    'recall.customer_notification': ['lotId', 'parcelId', 'orderId', 'qty'],
  };
  const allowed = fields[String(v['eventType'])];
  if (
    !allowed ||
    Object.keys(p).length !== allowed.length ||
    !Object.keys(p).every((k) => allowed.includes(k))
  )
    return false;
  return allowed.every((k) =>
    k.endsWith('Id')
      ? isEventUuid(p[k])
      : k.endsWith('Qty') || k === 'qty' || k === 'recoveryCount'
        ? Number.isSafeInteger(p[k]) && Number(p[k]) >= 0
        : k === 'eventTime'
          ? isEventUtcDate(p[k])
          : typeof p[k] === 'string' &&
            String(p[k]).length > 0 &&
            String(p[k]).length <= 100,
  );
}
