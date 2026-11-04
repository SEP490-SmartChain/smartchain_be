import { isEventUtcDate, isEventUuid } from './shipment-events';

/**
 * SS-1317 / UC-70: authorized available stock of one seller SKU across ORCA warehouses, published to
 * connected sales channels. `version` increases per seller × SKU so a replayed or late event never
 * replaces newer channel data. It is sellable, unreserved quantity — never on-hand.
 */
export const STOCK_AVAILABLE_CHANGED_TOPIC = 'stock.available_changed';

export interface StockAvailabilityPayloadV1 {
  readonly productId: string;
  readonly sku: string;
  readonly availableQty: number;
  readonly version: number;
}

export interface StockAvailabilityEventV1 {
  readonly eventId: string;
  readonly eventType: typeof STOCK_AVAILABLE_CHANGED_TOPIC;
  readonly schemaVersion: 1;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly ownerScope: 'TENANT';
  readonly tenantId: string;
  /** Seller-level projection across warehouses; no single warehouse owns it. */
  readonly warehouseId: null;
  readonly payload: StockAvailabilityPayloadV1;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && own.every((key) => keys.includes(key));
}

export function isStockAvailabilityEventV1(
  value: unknown,
): value is StockAvailabilityEventV1 {
  if (!record(value) || !record(value['payload'])) return false;
  const p = value['payload'];
  return (
    hasExactKeys(value, [
      'eventId',
      'eventType',
      'schemaVersion',
      'occurredAt',
      'recordedAt',
      'ownerScope',
      'tenantId',
      'warehouseId',
      'payload',
    ]) &&
    hasExactKeys(p, ['productId', 'sku', 'availableQty', 'version']) &&
    value['eventType'] === STOCK_AVAILABLE_CHANGED_TOPIC &&
    value['schemaVersion'] === 1 &&
    value['ownerScope'] === 'TENANT' &&
    value['warehouseId'] === null &&
    isEventUuid(value['eventId']) &&
    isEventUuid(value['tenantId']) &&
    isEventUtcDate(value['occurredAt']) &&
    isEventUtcDate(value['recordedAt']) &&
    isEventUuid(p['productId']) &&
    typeof p['sku'] === 'string' &&
    p['sku'].length > 0 &&
    p['sku'].length <= 100 &&
    typeof p['availableQty'] === 'number' &&
    Number.isSafeInteger(p['availableQty']) &&
    p['availableQty'] >= 0 &&
    typeof p['version'] === 'number' &&
    Number.isSafeInteger(p['version']) &&
    p['version'] >= 1
  );
}
