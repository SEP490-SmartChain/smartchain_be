import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { PrismaService } from '@smartchain/db';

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
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.is_worker', 'true', true)`;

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
    });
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
        } else {
          throw new Error(`Unsupported tenant outbox event: ${event.type}`);
        }

        // Mark event as PUBLISHED under worker RLS context
        await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT set_config('app.is_worker', 'true', true)`;
          await tx.outboxEvent.update({
            where: { id: event.id },
            data: {
              status: 'PUBLISHED',
              publishedAt: new Date(),
              lastError: null,
            },
          });
        });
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

        await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT set_config('app.is_worker', 'true', true)`;
          await tx.outboxEvent.update({
            where: { id: event.id },
            data: {
              attempts: nextAttempts,
              status: isExhausted ? 'FAILED' : 'PENDING',
              lastError: errorMsg,
              availableAt: nextAvailableAt,
            },
          });
        });
      }
    }

    return {
      processed: events.length,
      succeeded,
      failed,
    };
  }
}
