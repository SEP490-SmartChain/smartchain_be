import { RETURN_NOTICE_TOPICS } from '@orca/shared';
/**
 * Report 3 topics plus SS-1233 shipment contracts (spec DEC-08 change request).
 */
export const WEBHOOK_EVENT_TOPICS = [
  ...RETURN_NOTICE_TOPICS,
  'asn.received',
  'invoice.issued',
  'invoice.due_soon',
  'payout.sent',
  'payout.approved',
  'payout.review_reminder',
  'order.on_hold',
  'order.backorder',
  'order.hold_reminder',
  'order.backorder_followup',
  'order.ingested',
  'order.routed',
  'order.sla_breach',
  'recon.completed',
  'carrier.status_update',
  'inventory.low_stock',
  'stock.low',
  'lot.near_expiry',
  'shipment.status_changed',
  'shipment.returned',
  'stock.available_changed',
] as const;

export type WebhookEventTopic = (typeof WEBHOOK_EVENT_TOPICS)[number];

export const WEBHOOK_EVENT_TOPIC_SET: ReadonlySet<string> = new Set(
  WEBHOOK_EVENT_TOPICS,
);

export function isWebhookEventTopic(value: string): value is WebhookEventTopic {
  return WEBHOOK_EVENT_TOPIC_SET.has(value);
}
