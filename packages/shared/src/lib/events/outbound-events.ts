import {
  RETURN_NOTICE_TOPICS,
  isReturnNoticeEventV1,
  type ReturnNoticeEventV1,
} from './return-notice-events';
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
] as const;
export function isOutboundEventV1(
  value: unknown,
): value is
  | ShipmentEventV1
  | InventoryAlertEventV1
  | AsnReceivedEventV1
  | ReturnNoticeEventV1 {
  return (
    isReturnNoticeEventV1(value) ||
    isShipmentEventV1(value) ||
    isInventoryAlertEventV1(value) ||
    isAsnReceivedEventV1(value)
  );
}
