import { isEventUtcDate, isEventUuid } from './shipment-events';

export const INVENTORY_ALERT_TOPICS = [
  'lot.near_expiry',
  'stock.low',
  'inventory.low_stock',
] as const;
export type InventoryAlertTopic = (typeof INVENTORY_ALERT_TOPICS)[number];
export interface InventoryAlertPayloadV1 {
  readonly alertId: string;
  readonly productId: string;
  readonly lotId: string | null;
  readonly businessDate: string;
  readonly level: string;
  readonly remainingDays: number | null;
  readonly availableQty: number;
}
export interface InventoryAlertEventV1 {
  readonly eventId: string;
  readonly eventType: InventoryAlertTopic;
  readonly schemaVersion: 1;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly ownerScope: 'TENANT';
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly payload: InventoryAlertPayloadV1;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function isInventoryAlertEventV1(
  value: unknown,
): value is InventoryAlertEventV1 {
  if (!record(value) || !record(value['payload'])) return false;
  const p = value['payload'];
  const eventFields = [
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
  const payloadFields = [
    'alertId',
    'productId',
    'lotId',
    'businessDate',
    'level',
    'remainingDays',
    'availableQty',
  ];
  return (
    Object.keys(value).every((key) => eventFields.includes(key)) &&
    Object.keys(p).every((key) => payloadFields.includes(key)) &&
    INVENTORY_ALERT_TOPICS.some((topic) => topic === value['eventType']) &&
    value['schemaVersion'] === 1 &&
    value['ownerScope'] === 'TENANT' &&
    isEventUuid(value['eventId']) &&
    isEventUuid(value['tenantId']) &&
    isEventUuid(value['warehouseId']) &&
    isEventUtcDate(value['occurredAt']) &&
    isEventUtcDate(value['recordedAt']) &&
    isEventUuid(p['alertId']) &&
    p['alertId'] === value['eventId'] &&
    isEventUuid(p['productId']) &&
    (p['lotId'] === null || isEventUuid(p['lotId'])) &&
    typeof p['businessDate'] === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(p['businessDate']) &&
    Number.isFinite(Date.parse(p['businessDate'])) &&
    typeof p['level'] === 'string' &&
    ['NEAR_EXPIRY', 'NEAR_EXPIRY_LOCKED', 'EXPIRED', 'LOW_STOCK'].includes(
      p['level'],
    ) &&
    (p['remainingDays'] === null ||
      (typeof p['remainingDays'] === 'number' &&
        Number.isSafeInteger(p['remainingDays']))) &&
    typeof p['availableQty'] === 'number' &&
    Number.isSafeInteger(p['availableQty']) &&
    p['availableQty'] >= 0 &&
    (value['eventType'] === 'lot.near_expiry'
      ? p['lotId'] !== null && p['level'] !== 'LOW_STOCK'
      : p['level'] === 'LOW_STOCK')
  );
}
