/**
 * Closed set of outbound webhook topics from Report 3 (SRS §1806 / lines 1785–1790).
 */
export const WEBHOOK_EVENT_TOPICS = [
  'order.ingested',
  'order.routed',
  'order.sla_breach',
  'recon.completed',
  'carrier.status_update',
  'inventory.low_stock',
] as const;

export type WebhookEventTopic = (typeof WEBHOOK_EVENT_TOPICS)[number];

export const WEBHOOK_EVENT_TOPIC_SET: ReadonlySet<string> = new Set(
  WEBHOOK_EVENT_TOPICS,
);

export function isWebhookEventTopic(value: string): value is WebhookEventTopic {
  return WEBHOOK_EVENT_TOPIC_SET.has(value);
}
