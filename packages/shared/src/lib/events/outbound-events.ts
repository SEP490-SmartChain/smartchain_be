import {
  RETURN_NOTICE_TOPICS,
  isReturnNoticeEventV1,
  type ReturnNoticeEventV1,
} from './return-notice-events';
import {
  SELLER_NOTIFICATION_REQUESTED,
  isSellerNotificationEventV1,
  type SellerNotificationEventV1,
} from './seller-notification-events';
import {
  isInventoryAlertEventV1,
  INVENTORY_ALERT_TOPICS,
  type InventoryAlertEventV1,
} from './inventory-alert-events';
import {
  isShipmentEventV1,
  SHIPMENT_EVENT_TOPICS,
  type ShipmentEventV1,
} from './shipment-events';
import {
  ASN_RECEIVED_TOPIC,
  isAsnReceivedEventV1,
  type AsnReceivedEventV1,
} from './asn-received-events';

export const OUTBOUND_EVENT_TOPICS = [
  ...SHIPMENT_EVENT_TOPICS,
  ...RETURN_NOTICE_TOPICS,
  ...INVENTORY_ALERT_TOPICS,
  ASN_RECEIVED_TOPIC,
  SELLER_NOTIFICATION_REQUESTED,
] as const;
export function isOutboundEventV1(
  value: unknown,
): value is
  | ShipmentEventV1
  | InventoryAlertEventV1
  | AsnReceivedEventV1
  | ReturnNoticeEventV1
  | SellerNotificationEventV1 {
  return (
    isReturnNoticeEventV1(value) ||
    isShipmentEventV1(value) ||
    isInventoryAlertEventV1(value) ||
    isAsnReceivedEventV1(value) ||
    isSellerNotificationEventV1(value)
  );
}

/** Notification delivery intents expose the original business topic to subscribers. */
export function outboundWebhookTopic(
  event:
    | ShipmentEventV1
    | InventoryAlertEventV1
    | AsnReceivedEventV1
    | ReturnNoticeEventV1
    | SellerNotificationEventV1,
): string {
  return isSellerNotificationEventV1(event)
    ? event.payload.topic
    : event.eventType;
}
