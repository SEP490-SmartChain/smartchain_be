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

export const OUTBOUND_EVENT_TOPICS = [
  ...SHIPMENT_EVENT_TOPICS,
  ...INVENTORY_ALERT_TOPICS,
] as const;
export function isOutboundEventV1(
  value: unknown,
): value is ShipmentEventV1 | InventoryAlertEventV1 {
  return isShipmentEventV1(value) || isInventoryAlertEventV1(value);
}
