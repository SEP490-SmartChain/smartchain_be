import type {
  OutboxEvent,
  WebhookDelivery,
  WebhookEndpoint,
  WebhookDeliveryStatus,
} from '@prisma/client';

export interface WebhookDeliveryJob {
  readonly deliveryId: string;
  readonly tenantId: string;
  readonly correlationId: string;
}
export interface ClaimedShipmentEvent {
  readonly id: string;
  readonly tenantId: string;
  readonly type: string;
  readonly availableAt: Date;
}
export interface WebhookDeliveryContext {
  readonly delivery: WebhookDelivery;
  readonly event: OutboxEvent;
  readonly endpoint: WebhookEndpoint;
}
export interface DeliveryOutcome {
  readonly status: WebhookDeliveryStatus;
  readonly didPost: boolean;
  readonly responseCode: number | null;
  readonly lastError: string | null;
  readonly nextAttemptAt: Date | null;
}
export abstract class WebhookDeliveryRepository {
  abstract claim(limit: number): Promise<ClaimedShipmentEvent[]>;
  abstract materialize(
    event: ClaimedShipmentEvent,
  ): Promise<WebhookDeliveryJob[]>;
  abstract markPublished(event: ClaimedShipmentEvent): Promise<void>;
  abstract release(
    event: ClaimedShipmentEvent,
    isPermanent?: boolean,
  ): Promise<void>;
  abstract load(
    job: WebhookDeliveryJob,
  ): Promise<WebhookDeliveryContext | null>;
  abstract record(
    job: WebhookDeliveryJob,
    outcome: DeliveryOutcome,
  ): Promise<void>;
  abstract pending(
    tenantId: string,
    olderThan: Date,
    limit: number,
  ): Promise<WebhookDeliveryJob[]>;
  abstract resetTerminal(
    tenantId: string,
    deliveryId: string,
  ): Promise<WebhookDeliveryJob>;
}
