import { Inject, Optional } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';

import {
  ApplicationError,
  RealtimeEventBusPort,
  isEventUuid,
  isOutboundEventV1,
  outboundWebhookTopic,
  SIGNED_SENT_AT_TOPICS,
} from '@orca/shared';

import { WebhookDeliveryTransport } from '../adapters/webhook-delivery.transport';
import {
  WEBHOOK_DELIVERY_QUEUE,
  WebhookDeliveryConfig,
} from '../config/webhook-delivery.config';
import {
  WebhookDeliveryRepository,
  type WebhookDeliveryJob,
} from '../repositories/webhook-delivery.repository';
import { signWebhookBody } from '../webhooks/webhook-hmac';
import {
  decryptSecret,
  getCredentialEncryptionKey,
  isEncryptedSecretPayload,
  WEBHOOK_SECRET_HEADER,
} from '../webhooks/webhook-secret-crypto';

export function classifyWebhookResponse(
  code: number,
): 'success' | 'retry' | 'permanent' {
  if (code >= 200 && code < 300) return 'success';
  if (code === 429 || code >= 500) return 'retry';
  return 'permanent';
}

@Processor(WEBHOOK_DELIVERY_QUEUE, { concurrency: 10 })
export class WebhookDeliveryProcessor extends WorkerHost {
  constructor(
    private readonly repository: WebhookDeliveryRepository,
    private readonly transport: WebhookDeliveryTransport,
    private readonly config: WebhookDeliveryConfig,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {
    super();
  }

  override async process(job: Job<WebhookDeliveryJob>): Promise<void> {
    if (
      !isEventUuid(job.data?.deliveryId) ||
      !isEventUuid(job.data?.tenantId) ||
      typeof job.data?.correlationId !== 'string' ||
      job.data.correlationId.length > 200
    ) {
      throw new UnrecoverableError('FANOUT.INVALID_JOB');
    }
    const context = await this.repository.load(job.data);
    if (!context) return;
    const { endpoint, event } = context;
    const topic = isOutboundEventV1(event.payload)
      ? outboundWebhookTopic(event.payload)
      : event.type;
    let failure: string | null = null;
    let shouldRetry = false;
    let didPost = false;
    let code: number | null = null;
    if (
      !endpoint.isActive ||
      endpoint.deletedAt ||
      !endpoint.eventTypes.includes(topic)
    ) {
      failure = 'FANOUT.ENDPOINT_DISABLED';
    } else if (
      !isOutboundEventV1(event.payload) ||
      event.payload.eventId !== event.id ||
      event.payload.tenantId !== job.data.tenantId ||
      event.payload.warehouseId !== event.warehouseId ||
      event.payload.eventType !== event.type ||
      event.schemaVersion !== 1 ||
      event.ownerScope !== 'TENANT'
    ) {
      failure = 'FANOUT.INVALID_EVENT';
    } else {
      // Local misconfiguration is not a seller delivery failure. Do not mutate health.
      getCredentialEncryptionKey();
      let body: string | undefined;
      let signature: string | undefined;
      try {
        await this.transport.validate(endpoint.url);
        // New deliveries require encrypted-at-rest secrets; no plaintext legacy fallback.
        if (!isEncryptedSecretPayload(endpoint.secret))
          throw new UnrecoverableError('FANOUT.INVALID_SECRET');
        const secret = decryptSecret(endpoint.secret);
        if (!secret) throw new UnrecoverableError('FANOUT.INVALID_SECRET');
        body = JSON.stringify({
          eventId: event.id,
          topic,
          schemaVersion: 1,
          occurredAt: event.payload.occurredAt,
          tenantId: event.tenantId,
          // Replays sign the current delivery time, not the potentially old business event time.
          ...(SIGNED_SENT_AT_TOPICS.has(event.type)
            ? { sentAt: new Date().toISOString() }
            : {}),
          data: event.payload.payload,
        });
        signature = signWebhookBody(body, secret);
      } catch (error) {
        shouldRetry =
          error instanceof ApplicationError &&
          error.code === 'WEBHOOK.DNS_FAILED';
        failure = shouldRetry ? 'FANOUT.DNS_FAILED' : 'FANOUT.PREFLIGHT_FAILED';
      }
      if (body !== undefined && signature !== undefined) {
        try {
          didPost = true;
          code = await this.transport.post(endpoint.url, body, {
            'Content-Type': 'application/json',
            'X-Orca-Event-Id': event.id,
            [WEBHOOK_SECRET_HEADER]: signature,
          });
          const result = classifyWebhookResponse(code);
          shouldRetry = result === 'retry';
          failure = result === 'success' ? null : `FANOUT.HTTP_${code}`;
        } catch {
          shouldRetry = true;
          failure = 'FANOUT.NETWORK_ERROR';
        }
      }
    }
    const maxAttempts = job.opts.attempts ?? this.config.attempts;
    const exhausted = shouldRetry && job.attemptsMade + 1 >= maxAttempts;
    const status =
      failure === null
        ? 'DELIVERED'
        : !shouldRetry
          ? 'FAILED'
          : exhausted
            ? 'EXHAUSTED'
            : 'PENDING';
    const backoff = this.config.backoffMs * 2 ** job.attemptsMade;
    await this.repository.record(job.data, {
      status,
      didPost,
      responseCode: code,
      lastError: failure,
      nextAttemptAt:
        status === 'PENDING' ? new Date(Date.now() + backoff) : null,
    });
    if (status === 'EXHAUSTED') {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `webhook-exhausted:${job.data.deliveryId}`,
          topic: 'webhook.endpoint_exhausted',
          tenantId: job.data.tenantId,
          payload: {
            deliveryId: job.data.deliveryId,
            endpointId: endpoint.id,
            topic,
            lastError: failure ?? 'FANOUT.EXHAUSTED',
          },
        })
        .catch(() => undefined);
    }
    if (failure !== null) {
      if (!shouldRetry) throw new UnrecoverableError(failure);
      throw new Error(failure);
    }
  }
}
