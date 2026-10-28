import {
  SELLER_NOTIFICATION_TOPICS,
  type SellerNotificationCandidate,
} from '../ports/seller-notification-source';
import { isEventUtcDate, isEventUuid } from './shipment-events';

/** Delivery intent, distinct from the original financial/order event. */
export const SELLER_NOTIFICATION_REQUESTED =
  'seller.notification_requested' as const;
export interface SellerNotificationEventV1 {
  readonly eventId: string;
  readonly eventType: typeof SELLER_NOTIFICATION_REQUESTED;
  readonly schemaVersion: 1;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly ownerScope: 'TENANT';
  readonly tenantId: string;
  readonly warehouseId: null;
  readonly payload: SellerNotificationCandidate;
}
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export function isSellerNotificationCandidate(
  value: unknown,
): value is SellerNotificationCandidate {
  if (!record(value)) return false;
  const keys = [
    'topic',
    'resourceId',
    'sourceVersion',
    'occurredAt',
    'notBefore',
    'expiresAt',
  ];
  return (
    Object.keys(value).length === keys.length &&
    Object.keys(value).every((key) => keys.includes(key)) &&
    SELLER_NOTIFICATION_TOPICS.some((topic) => topic === value['topic']) &&
    isEventUuid(value['resourceId']) &&
    typeof value['sourceVersion'] === 'string' &&
    value['sourceVersion'].length > 0 &&
    value['sourceVersion'].length <= 100 &&
    isEventUtcDate(value['occurredAt']) &&
    isEventUtcDate(value['notBefore']) &&
    (value['expiresAt'] === null ||
      (isEventUtcDate(value['expiresAt']) &&
        value['expiresAt'] > value['notBefore']))
  );
}
export function isSellerNotificationEventV1(
  value: unknown,
): value is SellerNotificationEventV1 {
  if (!record(value)) return false;
  const keys = [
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
    Object.keys(value).length === keys.length &&
    Object.keys(value).every((key) => keys.includes(key)) &&
    value['eventType'] === SELLER_NOTIFICATION_REQUESTED &&
    value['schemaVersion'] === 1 &&
    value['ownerScope'] === 'TENANT' &&
    value['warehouseId'] === null &&
    isEventUuid(value['eventId']) &&
    isEventUuid(value['tenantId']) &&
    isEventUtcDate(value['occurredAt']) &&
    isEventUtcDate(value['recordedAt']) &&
    isSellerNotificationCandidate(value['payload'])
  );
}
