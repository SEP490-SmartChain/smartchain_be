import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { PrismaService } from '@smartchain/db';

import {
  API_KEY_ISSUED_EVENT,
  API_KEY_REVOKED_EVENT,
  isApiKeyIssuedEventV1,
  isApiKeyRevokedEventV1,
} from '../domain/api-key-events';
import { TenantStatusChangedEventV1 } from '../domain/tenant-status-events';
import type { WorkspaceUpdatedEventV1 } from '../domain/workspace-settings.types';
import { AuditLogPort } from '../ports/audit-log.port';

export interface OutboxProcessingSummary {
  readonly processed: number;
  readonly succeeded: number;
  readonly failed: number;
}

interface ClaimedOutboxEvent {
  readonly id: string;
  readonly tenantId: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly type: string;
  readonly payload: unknown;
  readonly attempts: number;
}

/**
 * Only event types this worker can audit are claimed. During a rolling deploy an
 * older worker must leave events introduced by a newer release PENDING for the
 * newer worker instead of burning their retries on "Unsupported" and failing them.
 */
const HANDLED_TENANT_EVENT_TYPES: readonly string[] = [
  'tenant.workspace_updated',
  'tenant.suspended',
  'tenant.unsuspended',
  API_KEY_ISSUED_EVENT,
  API_KEY_REVOKED_EVENT,
];

@Injectable()
export class TenantOutboxConsumerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(TenantOutboxConsumerService.name);
  private pollTimer: NodeJS.Timeout | null = null;
  private isProcessing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogPort,
  ) {}

  onApplicationBootstrap(): void {
    const isTest =
      process.env['NODE_ENV'] === 'test' ||
      Boolean(process.env['JEST_WORKER_ID']);
    const intervalMs = Number(process.env['OUTBOX_POLL_INTERVAL_MS'] ?? 5000);

    if (!isTest && intervalMs > 0) {
      this.logger.log(
        `Starting TenantOutboxConsumerService background polling (interval: ${intervalMs}ms)`,
      );
      this.pollTimer = setInterval(() => {
        void this.tick();
      }, intervalMs);
      this.pollTimer.unref?.();
    }
  }

  onApplicationShutdown(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
      this.logger.log('Stopped TenantOutboxConsumerService background polling');
    }
  }

  private async tick(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;
    try {
      await this.processPendingEvents();
    } catch (err) {
      this.logger.error({
        event: 'tenant_outbox_tick_failed',
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Atomically claims pending tenant outbox events across tenants.
   * Under FORCE ROW LEVEL SECURITY (app_user), uses the outbox_worker_access policy
   * via transaction-scoped app.is_worker = 'true'.
   * Uses FOR UPDATE SKIP LOCKED and a 2-minute lease timeout to ensure zero double-processing.
   */
  private async claimPendingEvents(
    limit: number,
  ): Promise<ClaimedOutboxEvent[]> {
    return this.prisma.withSystemJobContext(
      'iam_outbox_audit',
      'outbox.update',
      async (tx) => {
        const claimed = await tx.$queryRaw<
          Array<{
            id: string;
            tenant_id: string;
            aggregate_type: string;
            aggregate_id: string;
            type: string;
            payload: unknown;
            attempts: number;
          }>
        >`
        WITH pending_candidates AS (
          SELECT id
          FROM outbox_events
          WHERE aggregate_type = 'tenant'
            AND type = ANY(${HANDLED_TENANT_EVENT_TYPES})
            AND status = 'PENDING'
            AND available_at <= NOW()
          ORDER BY created_at ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE outbox_events o
        SET available_at = NOW() + INTERVAL '2 minutes',
            updated_at = NOW()
        FROM pending_candidates pc
        WHERE o.id = pc.id
        RETURNING o.id, o.tenant_id, o.aggregate_type, o.aggregate_id, o.type, o.payload, o.attempts
      `;

        return claimed.map((row) => ({
          id: row.id,
          tenantId: row.tenant_id,
          aggregateType: row.aggregate_type,
          aggregateId: row.aggregate_id,
          type: row.type,
          payload: row.payload,
          attempts: row.attempts,
        }));
      },
    );
  }

  async processPendingEvents(limit = 20): Promise<OutboxProcessingSummary> {
    const events = await this.claimPendingEvents(limit);

    let succeeded = 0;
    let failed = 0;

    for (const event of events) {
      try {
        if (event.type === 'tenant.workspace_updated') {
          const payload = (event.payload ?? {}) as WorkspaceUpdatedEventV1;
          if (
            payload.version !== '1.0' ||
            typeof payload.actorUserId !== 'string' ||
            typeof payload.before !== 'object' ||
            payload.before === null ||
            typeof payload.after !== 'object' ||
            payload.after === null
          ) {
            throw new Error('Invalid tenant.workspace_updated event payload');
          }
          await this.auditLog.record({
            tenantId: event.tenantId,
            userId: payload.actorUserId,
            entityType: 'tenant',
            entityId: event.aggregateId,
            action: 'WORKSPACE_SETTINGS_UPDATED',
            before: { ...payload.before },
            after: { ...payload.after },
            outboxEventId: event.id,
          });
        } else if (
          event.type === 'tenant.suspended' ||
          event.type === 'tenant.unsuspended'
        ) {
          const payload = (event.payload ?? {}) as TenantStatusChangedEventV1;
          const isSuspended = event.type === 'tenant.suspended';
          await this.auditLog.record({
            tenantId: event.tenantId,
            userId: payload.actorUserId,
            entityType: 'tenant',
            entityId: event.aggregateId,
            action: isSuspended ? 'TENANT_SUSPENDED' : 'TENANT_UNSUSPENDED',
            before: { status: payload.beforeStatus },
            after: {
              status: payload.afterStatus,
              ...(isSuspended
                ? {
                    reason: payload.reason,
                    internalNote: payload.internalNote ?? null,
                  }
                : { restorationReason: payload.restorationReason }),
            },
            ip: payload.ip,
            outboxEventId: event.id,
          });
        } else if (event.type === API_KEY_ISSUED_EVENT) {
          if (!isApiKeyIssuedEventV1(event.payload)) {
            throw new Error('Invalid tenant.api_key_issued event payload');
          }
          const payload = event.payload;
          await this.auditLog.record({
            tenantId: event.tenantId,
            userId: payload.actorUserId,
            entityType: 'api_key',
            entityId: payload.apiKeyId,
            action: 'IAM_API_KEY_ISSUED',
            before: {},
            after: {
              name: payload.name,
              keyPrefix: payload.keyPrefix,
              scopes: [...payload.scopes],
              expiresAt: payload.expiresAt,
              issuedAt: payload.issuedAt,
            },
            outboxEventId: event.id,
          });
        } else if (event.type === API_KEY_REVOKED_EVENT) {
          if (!isApiKeyRevokedEventV1(event.payload)) {
            throw new Error('Invalid tenant.api_key_revoked event payload');
          }
          const payload = event.payload;
          await this.auditLog.record({
            tenantId: event.tenantId,
            userId: payload.actorUserId,
            entityType: 'api_key',
            entityId: payload.apiKeyId,
            action: 'IAM_API_KEY_REVOKED',
            before: { status: 'ACTIVE' },
            after: {
              status: 'REVOKED',
              name: payload.name,
              keyPrefix: payload.keyPrefix,
              revokedAt: payload.revokedAt,
            },
            outboxEventId: event.id,
          });
        } else {
          throw new Error(`Unsupported tenant outbox event: ${event.type}`);
        }

        // Mark event as PUBLISHED under worker RLS context
        await this.prisma.withSystemJobContext(
          'iam_outbox_audit',
          'outbox.update',
          async (tx) => {
            await tx.outboxEvent.update({
              where: { id: event.id },
              data: {
                status: 'PUBLISHED',
                publishedAt: new Date(),
                lastError: null,
              },
            });
          },
          { tenantId: event.tenantId, jobId: event.id },
        );
        succeeded++;
      } catch (err) {
        failed++;
        const nextAttempts = event.attempts + 1;
        const isExhausted = nextAttempts >= 5;
        const backoffMs = Math.min(1000 * Math.pow(2, nextAttempts), 60000);
        const nextAvailableAt = new Date(Date.now() + backoffMs);

        this.logger.error({
          event: 'tenant_outbox_event_failed',
          eventId: event.id,
          tenantId: event.tenantId,
          attempts: nextAttempts,
          isExhausted,
          error: err instanceof Error ? err.message : String(err),
        });

        const errorMsg = err instanceof Error ? err.message : String(err);

        await this.prisma.withSystemJobContext(
          'iam_outbox_audit',
          'outbox.update',
          async (tx) => {
            await tx.outboxEvent.update({
              where: { id: event.id },
              data: {
                attempts: nextAttempts,
                status: isExhausted ? 'FAILED' : 'PENDING',
                lastError: errorMsg,
                availableAt: nextAvailableAt,
              },
            });
          },
          { tenantId: event.tenantId, jobId: event.id },
        );
      }
    }

    return {
      processed: events.length,
      succeeded,
      failed,
    };
  }
}
