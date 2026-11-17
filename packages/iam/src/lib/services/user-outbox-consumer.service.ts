import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { PrismaService } from '@orca/db';

import {
  USER_PROFILE_UPDATED_EVENT_VERSION,
  type UserProfileUpdatedEventV1,
} from '../domain/staff-account-events';
import { StaffInvitationQueuePort } from '../ports/staff-invitation-queue.port';
import { AuditLogPort } from '../ports/audit-log.port';

export interface OutboxProcessingSummary {
  readonly processed: number;
  readonly succeeded: number;
  readonly failed: number;
}

interface ClaimedOutboxEvent {
  readonly id: string;
  readonly tenantId: string | null;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly type: string;
  readonly payload: unknown;
  readonly attempts: number;
}

class InvalidUserOutboxEventError extends Error {}

function isProfileSnapshot(value: unknown): value is {
  readonly fullName: string;
  readonly phone: string | null;
  readonly avatarUrl: string | null;
} {
  if (typeof value !== 'object' || value === null) return false;
  const snapshot = value as Record<string, unknown>;
  return (
    typeof snapshot['fullName'] === 'string' &&
    (typeof snapshot['phone'] === 'string' || snapshot['phone'] === null) &&
    (typeof snapshot['avatarUrl'] === 'string' ||
      snapshot['avatarUrl'] === null)
  );
}

@Injectable()
export class UserOutboxConsumerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(UserOutboxConsumerService.name);
  private pollTimer: NodeJS.Timeout | null = null;
  private isProcessing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly invitationQueue: StaffInvitationQueuePort,
    private readonly auditLog: AuditLogPort,
  ) {}

  onApplicationBootstrap(): void {
    const isTest =
      process.env['NODE_ENV'] === 'test' ||
      Boolean(process.env['JEST_WORKER_ID']);
    const intervalMs = Number(process.env['OUTBOX_POLL_INTERVAL_MS'] ?? 5000);

    if (!isTest && intervalMs > 0) {
      this.logger.log(
        `Starting UserOutboxConsumerService background polling (interval: ${intervalMs}ms)`,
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
      this.logger.log('Stopped UserOutboxConsumerService background polling');
    }
  }

  private async tick(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;
    try {
      await this.processPendingEvents();
    } catch (err) {
      this.logger.error({
        event: 'user_outbox_tick_failed',
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.isProcessing = false;
    }
  }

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
            tenant_id: string | null;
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
          WHERE ((aggregate_type = 'user' AND type IN ('user.staff_invited', 'user.account_locked', 'user.account_unlocked', 'user.profile_updated', 'user.google_linked', 'user.invitation_accepted_via_google', 'user.google_business_registered')) OR (aggregate_type = 'platform_user' AND type IN ('platform_user.warehouses_assigned', 'platform_user.profile_updated') AND owner_scope = 'PLATFORM' AND tenant_id IS NULL) OR (aggregate_type = 'tariff' AND type = 'tariff.audit' AND owner_scope = 'PLATFORM' AND tenant_id IS NULL))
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
        const payload = (event.payload ?? {}) as Record<string, unknown>;

        if (event.type === 'tariff.audit') {
          if (
            event.tenantId !== null ||
            event.aggregateType !== 'tariff' ||
            payload['version'] !== 1 ||
            typeof payload['actorId'] !== 'string' ||
            payload['tariffId'] !== event.aggregateId ||
            typeof payload['revision'] !== 'number' ||
            !Number.isSafeInteger(payload['revision']) ||
            payload['revision'] < 1 ||
            typeof payload['action'] !== 'string' ||
            ![
              'purchase.created',
              'purchase.updated',
              'purchase.published',
              'purchase.closed',
              'sell.created',
              'sell.updated',
              'sell.published',
              'sell.closed',
            ].includes(payload['action'])
          )
            throw new InvalidUserOutboxEventError('Invalid tariff audit event');
          const before = payload['before'];
          const after = payload['after'];
          if (
            !before ||
            typeof before !== 'object' ||
            Array.isArray(before) ||
            !after ||
            typeof after !== 'object' ||
            Array.isArray(after)
          )
            throw new InvalidUserOutboxEventError(
              'Invalid tariff audit snapshots',
            );
          await this.auditLog.record({
            tenantId: null,
            ownerScope: 'PLATFORM',
            userId: payload['actorId'],
            entityType: 'tariff',
            entityId: event.aggregateId,
            action: 'TARIFF_CHANGED',
            before: before as Record<string, unknown>,
            after: after as Record<string, unknown>,
            outboxEventId: event.id,
          });
        } else if (event.type === 'platform_user.warehouses_assigned') {
          const before = payload['before'] as
            | Record<string, unknown>
            | undefined;
          const after = payload['after'] as Record<string, unknown> | undefined;
          const ids = (value: unknown): value is string[] =>
            Array.isArray(value) &&
            value.length <= 100 &&
            value.every(
              (id) =>
                typeof id === 'string' &&
                /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                  id,
                ),
            );
          if (
            event.tenantId !== null ||
            event.aggregateType !== 'platform_user' ||
            payload['version'] !== 1 ||
            typeof payload['actorUserId'] !== 'string' ||
            payload['targetUserId'] !== event.aggregateId ||
            !ids(before?.['warehouseIds']) ||
            !ids(after?.['warehouseIds']) ||
            typeof payload['updatedAt'] !== 'string' ||
            !Number.isFinite(Date.parse(payload['updatedAt']))
          )
            throw new InvalidUserOutboxEventError(
              'Invalid platform warehouse assignment event',
            );
          await this.auditLog.record({
            tenantId: null,
            ownerScope: 'PLATFORM',
            userId: payload['actorUserId'],
            entityType: 'platform_user',
            entityId: event.aggregateId,
            action: 'IAM_STAFF_WAREHOUSES_ASSIGNED',
            before: { warehouseIds: before['warehouseIds'] },
            after: {
              warehouseIds: after['warehouseIds'],
              updatedAt: payload['updatedAt'],
            },
            outboxEventId: event.id,
          });
        } else if (
          event.tenantId === null &&
          event.type !== 'platform_user.profile_updated'
        ) {
          throw new InvalidUserOutboxEventError(
            'Tenant event requires a seller owner',
          );
        } else if (event.type === 'user.staff_invited') {
          if (event.tenantId === null) {
            throw new InvalidUserOutboxEventError(
              'Tenant invitation requires a seller owner',
            );
          }
          // Enqueue email job — payload contains IDs only, no secrets (see convention §4.2)
          await this.invitationQueue.enqueue({
            version: 1,
            jobId: `invitation-${event.aggregateId}`,
            tenantId: event.tenantId,
            userId: event.aggregateId,
          });

          await this.auditLog.record({
            tenantId: event.tenantId,
            userId: payload['actorUserId'] as string,
            entityType: 'user',
            entityId: event.aggregateId,
            action: 'IAM_STAFF_INVITED',
            before: {},
            after: {
              userId: payload['userId'],
              createdAt: payload['createdAt'],
            },
            outboxEventId: event.id,
          });
        } else if (
          event.type === 'user.account_locked' ||
          event.type === 'user.account_unlocked'
        ) {
          await this.auditLog.record({
            tenantId: event.tenantId,
            userId: payload['actorUserId'] as string,
            entityType: 'user',
            entityId: event.aggregateId,
            action:
              event.type === 'user.account_locked'
                ? 'IAM_STAFF_LOCKED'
                : 'IAM_STAFF_UNLOCKED',
            before: { status: payload['beforeStatus'] },
            after: {
              status: payload['afterStatus'],
              changedAt: payload['changedAt'],
            },
            outboxEventId: event.id,
          });
        } else if (
          event.type === 'user.profile_updated' ||
          event.type === 'platform_user.profile_updated'
        ) {
          const profile = payload as unknown as UserProfileUpdatedEventV1;
          if (
            (event.type === 'platform_user.profile_updated' &&
              (event.tenantId !== null ||
                event.aggregateType !== 'platform_user' ||
                profile.targetUserId !== event.aggregateId ||
                profile.actorUserId !== profile.targetUserId)) ||
            profile.version !== USER_PROFILE_UPDATED_EVENT_VERSION ||
            typeof profile.actorUserId !== 'string' ||
            typeof profile.targetUserId !== 'string' ||
            !isProfileSnapshot(profile.before) ||
            !isProfileSnapshot(profile.after) ||
            typeof profile.updatedAt !== 'string' ||
            !Number.isFinite(Date.parse(profile.updatedAt))
          ) {
            throw new InvalidUserOutboxEventError(
              'Invalid user.profile_updated event payload',
            );
          }
          await this.auditLog.record({
            tenantId: event.tenantId,
            userId: profile.actorUserId,
            ...(event.type === 'platform_user.profile_updated'
              ? { ownerScope: 'PLATFORM' as const }
              : {}),
            entityType:
              event.type === 'platform_user.profile_updated'
                ? 'platform_user'
                : 'user',
            entityId: profile.targetUserId,
            action: 'IAM_STAFF_PROFILE_UPDATED',
            before: {
              targetUserId: profile.targetUserId,
              ...profile.before,
            },
            after: {
              targetUserId: profile.targetUserId,
              ...profile.after,
              updatedAt: profile.updatedAt,
            },
            outboxEventId: event.id,
          });
        } else if (
          event.type === 'user.google_linked' ||
          event.type === 'user.invitation_accepted_via_google' ||
          event.type === 'user.google_business_registered'
        ) {
          if (
            event.tenantId === null ||
            event.aggregateType !== 'user' ||
            payload['userId'] !== event.aggregateId ||
            payload['tenantId'] !== event.tenantId
          ) {
            throw new InvalidUserOutboxEventError(
              'Invalid Google OAuth user outbox payload',
            );
          }
          const googleAction =
            event.type === 'user.google_linked'
              ? 'IAM_GOOGLE_LINKED'
              : event.type === 'user.invitation_accepted_via_google'
                ? 'IAM_GOOGLE_INVITATION_ACCEPTED'
                : 'IAM_GOOGLE_BUSINESS_REGISTERED';
          await this.auditLog.record({
            tenantId: event.tenantId,
            userId: event.aggregateId,
            entityType: 'user',
            entityId: event.aggregateId,
            action: googleAction,
            before: {},
            after: {
              userId: event.aggregateId,
              tenantId: event.tenantId,
              via: payload['via'] === 'google' ? 'google' : 'unknown',
            },
            outboxEventId: event.id,
          });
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
          {
            ...(event.tenantId ? { tenantId: event.tenantId } : {}),
            jobId: event.id,
          },
        );
        succeeded++;
      } catch (err) {
        failed++;
        const nextAttempts = event.attempts + 1;
        const isNonRetryable = err instanceof InvalidUserOutboxEventError;
        const isExhausted = isNonRetryable || nextAttempts >= 5;
        const exponentialBackoffMs = Math.min(
          1000 * Math.pow(2, nextAttempts),
          60000,
        );
        const jitterMs = Math.floor(
          Math.random() * Math.min(exponentialBackoffMs / 4, 1000),
        );
        const backoffMs = exponentialBackoffMs + jitterMs;
        const nextAvailableAt = new Date(Date.now() + backoffMs);

        this.logger.error({
          event: 'user_outbox_event_failed',
          eventId: event.id,
          tenantId: event.tenantId,
          attempts: nextAttempts,
          isExhausted,
          retryable: !isNonRetryable,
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
          {
            ...(event.tenantId ? { tenantId: event.tenantId } : {}),
            jobId: event.id,
          },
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
