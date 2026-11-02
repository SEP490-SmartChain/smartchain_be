import { Injectable, Logger } from '@nestjs/common';

import { PrismaService, type OrcaRlsAction } from '@orca/db';
import {
  ApplicationError,
  isShipmentEventV1,
  isOutboundEventV1,
  OUTBOUND_EVENT_TOPICS,
  RETURN_NOTICE_TOPICS,
  outboundWebhookTopic,
} from '@orca/shared';

import {
  FANOUT_SYSTEM_JOB,
  WebhookDeliveryConfig,
} from '../config/webhook-delivery.config';
import {
  WebhookDeliveryRepository,
  type ClaimedShipmentEvent,
  type DeliveryOutcome,
  type WebhookDeliveryContext,
  type WebhookDeliveryJob,
} from './webhook-delivery.repository';

@Injectable()
export class PrismaWebhookDeliveryRepository extends WebhookDeliveryRepository {
  private readonly logger = new Logger(PrismaWebhookDeliveryRepository.name);
  constructor(
    private readonly db: PrismaService,
    private readonly config: WebhookDeliveryConfig,
  ) {
    super();
  }

  override async claim(limit: number): Promise<ClaimedShipmentEvent[]> {
    return this.db.withSystemJobContext(
      FANOUT_SYSTEM_JOB,
      'outbox.update',
      async (tx) => {
        // Recover an exhausted lease even when a process died before release().
        const exhausted = await tx.$queryRaw<
          Array<{ id: string; tenantId: string }>
        >`
          UPDATE outbox_events SET status='FAILED', last_error='FANOUT.SCHEDULING_EXHAUSTED', updated_at=now()
          WHERE type=ANY(${[...OUTBOUND_EVENT_TOPICS]}) AND owner_scope='TENANT' AND tenant_id IS NOT NULL
            AND status='PENDING' AND available_at<=now() AND attempts>=${this.config.outboxMaxAttempts}
          RETURNING id, tenant_id AS "tenantId"`;
        for (const item of exhausted)
          this.logger.error({
            code: 'FANOUT.SCHEDULING_EXHAUSTED',
            eventId: item.id,
            tenantId: item.tenantId,
          });
        return tx.$queryRaw<ClaimedShipmentEvent[]>`
      WITH candidates AS (
        SELECT id FROM outbox_events
        WHERE type = ANY(${[...OUTBOUND_EVENT_TOPICS]}) AND owner_scope='TENANT'
          AND tenant_id IS NOT NULL AND status='PENDING' AND available_at<=now() AND attempts<${this.config.outboxMaxAttempts}
        ORDER BY created_at, id LIMIT ${Math.min(Math.max(1, limit), 50)} FOR UPDATE SKIP LOCKED
      ) UPDATE outbox_events o
        SET available_at=date_trunc('milliseconds',now())+(${this.config.leaseMs} * interval '1 millisecond'), updated_at=now(), attempts=o.attempts+1
        FROM candidates c WHERE o.id=c.id
        RETURNING o.id, o.tenant_id AS "tenantId", o.type, o.available_at AS "availableAt"`;
      },
    );
  }

  private async action(
    tx: Parameters<typeof PrismaService.applyOrcaContext>[0],
    tenantId: string,
    action: OrcaRlsAction,
  ): Promise<void> {
    await PrismaService.applyOrcaContext(tx, {
      actorScope: 'SYSTEM',
      systemJob: FANOUT_SYSTEM_JOB,
      tenantId,
      action,
    });
  }

  override async materialize(
    event: ClaimedShipmentEvent,
  ): Promise<WebhookDeliveryJob[]> {
    return this.db.withSystemJobContext(
      FANOUT_SYSTEM_JOB,
      'webhook.read',
      async (tx) => {
        await this.action(tx, event.tenantId, 'outbox.read');
        const source = await tx.outboxEvent.findFirst({
          where: { id: event.id, tenantId: event.tenantId },
        });
        if (!source || !isOutboundEventV1(source.payload))
          throw new ApplicationError({
            category: 'VALIDATION',
            code: 'FANOUT.INVALID_EVENT',
            message: 'Outbound event requires a valid versioned payload.',
          });
        if (isShipmentEventV1(source.payload)) {
          const statuses = await tx.standardShipmentStatus.findMany({
            where: {
              code: {
                in: [
                  source.payload.payload.previousStatus,
                  source.payload.payload.status,
                ],
              },
            },
            select: { code: true },
          });
          if (statuses.length !== 2)
            throw new ApplicationError({
              category: 'VALIDATION',
              code: 'FANOUT.UNKNOWN_STATUS',
              message: 'Shipment event contains an unknown standard status.',
            });
        }
        await this.action(tx, event.tenantId, 'webhook.read');
        const endpoints = await tx.webhookEndpoint.findMany({
          where: {
            tenantId: event.tenantId,
            isActive: true,
            deletedAt: null,
            eventTypes: { has: outboundWebhookTopic(source.payload) },
          },
          select: { id: true },
        });
        if (
          !endpoints.length &&
          RETURN_NOTICE_TOPICS.some((t) => t === event.type)
        )
          throw new ApplicationError({
            category: 'DEPENDENCY_UNAVAILABLE',
            code: 'FANOUT.SUBSCRIBER_REQUIRED',
            message: 'A subscribed seller channel is required.',
          });
        await this.action(tx, event.tenantId, 'webhook_delivery.create');
        await tx.webhookDelivery.createMany({
          data: endpoints.map((endpoint) => ({
            tenantId: event.tenantId,
            endpointId: endpoint.id,
            eventId: event.id,
          })),
          skipDuplicates: true,
        });
        await this.action(tx, event.tenantId, 'webhook_delivery.read');
        const deliveries = await tx.webhookDelivery.findMany({
          where: {
            tenantId: event.tenantId,
            eventId: event.id,
            status: 'PENDING',
          },
          select: { id: true },
        });
        return deliveries.map((delivery) => ({
          deliveryId: delivery.id,
          tenantId: event.tenantId,
          correlationId: event.id,
        }));
      },
      { tenantId: event.tenantId, jobId: event.id },
    );
  }

  override async markPublished(event: ClaimedShipmentEvent): Promise<void> {
    await this.db.withSystemJobContext(
      FANOUT_SYSTEM_JOB,
      'outbox.update',
      async (tx) => {
        await tx.outboxEvent.updateMany({
          where: {
            id: event.id,
            tenantId: event.tenantId,
            status: 'PENDING',
            availableAt: event.availableAt,
          },
          data: {
            status: 'PUBLISHED',
            publishedAt: new Date(),
            lastError: null,
          },
        });
      },
      { tenantId: event.tenantId, jobId: event.id },
    );
  }

  override async release(
    event: ClaimedShipmentEvent,
    isPermanent = false,
  ): Promise<void> {
    await this.db.withSystemJobContext(
      FANOUT_SYSTEM_JOB,
      'outbox.update',
      async (tx) => {
        const rows = await tx.$queryRaw<
          Array<{ status: string; lastError: string }>
        >`
          UPDATE outbox_events SET
            status=CASE WHEN ${isPermanent} OR attempts>=${this.config.outboxMaxAttempts} THEN 'FAILED'::"OutboxStatus" ELSE 'PENDING'::"OutboxStatus" END,
            available_at=now()+(${this.config.pollIntervalMs} * interval '1 millisecond'), updated_at=now(),
            last_error=CASE WHEN ${isPermanent} THEN 'FANOUT.INVALID_EVENT' WHEN attempts>=${this.config.outboxMaxAttempts} THEN 'FANOUT.SCHEDULING_EXHAUSTED' ELSE 'FANOUT.SCHEDULING_FAILED' END
          WHERE id=${event.id}::uuid AND tenant_id=${event.tenantId}::uuid AND status='PENDING' AND available_at=${event.availableAt}
          RETURNING status, last_error AS "lastError"`;
        if (rows[0]?.status === 'FAILED')
          this.logger.error({
            code: rows[0].lastError,
            eventId: event.id,
            tenantId: event.tenantId,
          });
      },
      { tenantId: event.tenantId, jobId: event.id },
    );
  }

  override async load(
    job: WebhookDeliveryJob,
  ): Promise<WebhookDeliveryContext | null> {
    return this.db.withSystemJobContext(
      FANOUT_SYSTEM_JOB,
      'webhook_delivery.read',
      async (tx) => {
        const delivery = await tx.webhookDelivery.findFirst({
          where: { id: job.deliveryId, tenantId: job.tenantId },
        });
        if (!delivery || delivery.status !== 'PENDING') return null;
        await this.action(tx, job.tenantId, 'outbox.read');
        const event = await tx.outboxEvent.findFirst({
          where: { id: delivery.eventId, tenantId: job.tenantId },
        });
        await this.action(tx, job.tenantId, 'webhook.read');
        const endpoint = await tx.webhookEndpoint.findFirst({
          where: { id: delivery.endpointId, tenantId: job.tenantId },
        });
        return event && endpoint ? { delivery, event, endpoint } : null;
      },
      { tenantId: job.tenantId, jobId: job.deliveryId },
    );
  }

  override async record(
    job: WebhookDeliveryJob,
    outcome: DeliveryOutcome,
  ): Promise<void> {
    await this.db.withSystemJobContext(
      FANOUT_SYSTEM_JOB,
      'webhook_delivery.update',
      async (tx) => {
        const delivery = await tx.webhookDelivery.findFirst({
          where: { id: job.deliveryId, tenantId: job.tenantId },
        });
        if (!delivery || delivery.status !== 'PENDING') return;
        await tx.webhookDelivery.updateMany({
          where: {
            id: job.deliveryId,
            tenantId: job.tenantId,
            status: 'PENDING',
          },
          data: {
            status: outcome.status,
            attempts: { increment: outcome.didPost ? 1 : 0 },
            responseCode: outcome.responseCode,
            lastError: outcome.lastError,
            nextAttemptAt: outcome.nextAttemptAt,
          },
        });
        if (outcome.status === 'PENDING') return;
        // Serialize health evaluation on the endpoint; technical failures never mutate shipments.
        await this.action(tx, job.tenantId, 'webhook.update');
        await tx.$queryRaw`SELECT id FROM webhook_endpoints WHERE id=${delivery.endpointId}::uuid AND tenant_id=${job.tenantId}::uuid FOR UPDATE`;
        await this.action(tx, job.tenantId, 'webhook_delivery.read');
        const recent = await tx.webhookDelivery.findMany({
          where: {
            endpointId: delivery.endpointId,
            tenantId: job.tenantId,
            status: { in: ['DELIVERED', 'FAILED', 'EXHAUSTED'] },
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
          take: this.config.healthFailureThreshold,
          select: { status: true },
        });
        const failed =
          recent.length === this.config.healthFailureThreshold &&
          recent.every((item) => item.status !== 'DELIVERED');
        if (outcome.status === 'DELIVERED' || failed) {
          await this.action(tx, job.tenantId, 'webhook.update');
          const health = outcome.status === 'DELIVERED' ? 'HEALTHY' : 'FAILED';
          await tx.$executeRaw`UPDATE webhook_endpoints SET status=${health}::"WebhookEndpointStatus"
          WHERE id=${delivery.endpointId}::uuid AND tenant_id=${job.tenantId}::uuid`;
        }
      },
      { tenantId: job.tenantId, jobId: job.deliveryId },
    );
  }

  override async pending(
    tenantId: string,
    olderThan: Date,
    limit: number,
  ): Promise<WebhookDeliveryJob[]> {
    return this.db.withSystemJobContext(
      FANOUT_SYSTEM_JOB,
      'webhook_delivery.read',
      async (tx) => {
        const deliveries = await tx.webhookDelivery.findMany({
          where: { tenantId, status: 'PENDING', updatedAt: { lte: olderThan } },
          take: Math.min(Math.max(1, limit), 50),
          orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
          select: { id: true, eventId: true },
        });
        return deliveries.map((d) => ({
          deliveryId: d.id,
          tenantId,
          correlationId: d.eventId,
        }));
      },
      { tenantId },
    );
  }

  /** Explicit operator replay only. Lifetime POST attempts remain auditable. */
  override async resetTerminal(
    tenantId: string,
    deliveryId: string,
  ): Promise<WebhookDeliveryJob> {
    return this.db.withSystemJobContext(
      FANOUT_SYSTEM_JOB,
      'webhook_delivery.read',
      async (tx) => {
        const delivery = await tx.webhookDelivery.findFirst({
          where: {
            id: deliveryId,
            tenantId,
            status: { in: ['FAILED', 'EXHAUSTED'] },
          },
        });
        if (!delivery)
          throw new ApplicationError({
            category: 'BUSINESS_RULE',
            code: 'FANOUT.TERMINAL_DELIVERY_REQUIRED',
            message: 'Replay requires a failed or exhausted delivery.',
          });
        await this.action(tx, tenantId, 'outbox.read');
        const event = await tx.outboxEvent.findFirst({
          where: { id: delivery.eventId, tenantId },
        });
        await this.action(tx, tenantId, 'webhook.read');
        const endpoint = await tx.webhookEndpoint.findFirst({
          where: {
            id: delivery.endpointId,
            tenantId,
            isActive: true,
            deletedAt: null,
            eventTypes: { has: event?.type ?? '' },
          },
        });
        if (!event || !endpoint)
          throw new ApplicationError({
            category: 'BUSINESS_RULE',
            code: 'FANOUT.REPLAY_NOT_ALLOWED',
            message: 'Replay requires an active subscribed endpoint and event.',
          });
        await this.action(tx, tenantId, 'webhook_delivery.update');
        const updated = await tx.webhookDelivery.updateMany({
          where: { id: deliveryId, tenantId, status: delivery.status },
          data: {
            status: 'PENDING',
            nextAttemptAt: null,
            lastError: 'FANOUT.MANUAL_REPLAY',
          },
        });
        if (updated.count !== 1)
          throw new ApplicationError({
            category: 'CONFLICT',
            code: 'FANOUT.REPLAY_CONFLICT',
            message: 'Delivery state changed during replay.',
          });
        return { deliveryId, tenantId, correlationId: delivery.eventId };
      },
      { tenantId, jobId: deliveryId },
    );
  }
}
