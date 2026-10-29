export const SELLER_NOTIFICATION_TOPICS = [
  'invoice.issued',
  'invoice.due_soon',
  'payout.sent',
  'payout.approved',
  'payout.review_reminder',
  'order.on_hold',
  'order.backorder',
  'order.hold_reminder',
  'order.backorder_followup',
] as const;

export type SellerNotificationTopic =
  (typeof SELLER_NOTIFICATION_TOPICS)[number];
export interface SellerNotificationCandidate {
  readonly topic: SellerNotificationTopic;
  readonly resourceId: string;
  /** Stable business episode, not the notification delivery attempt. */
  readonly sourceVersion: string;
  readonly occurredAt: string;
  readonly notBefore: string;
  readonly expiresAt: string | null;
}
export interface SellerNotificationIdentity {
  readonly actorScope: 'TENANT';
  readonly tenantId: string;
  readonly sellerUserId: string;
}
/** Domain packages retain eligibility decisions; the edge only records delivery. */
export interface SellerNotificationSource {
  readonly family: 'BILLING' | 'ORDERS';
  discover(
    actor: SellerNotificationIdentity,
    now: Date,
  ): Promise<SellerNotificationCandidate[]>;
  current(
    candidate: SellerNotificationCandidate,
    actor: SellerNotificationIdentity,
    now: Date,
  ): Promise<boolean>;
}

export function sellerNotificationKey(
  value: SellerNotificationCandidate,
): string {
  return `${value.topic}:${value.resourceId}:${value.sourceVersion}`;
}
