import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@smartchain/db';

import { AuditLogPort } from '../ports/audit-log.port';

export interface OutboxProcessingSummary {
  readonly processed: number;
  readonly succeeded: number;
  readonly failed: number;
}

interface TenantOutboxPayload {
  readonly actorUserId?: string;
  readonly actorEmail?: string;
  readonly beforeStatus?: string;
  readonly afterStatus?: string;
  readonly reason?: string;
  readonly internalNote?: string | null;
  readonly restorationReason?: string;
  readonly ip?: string;
  readonly userAgent?: string;
}

@Injectable()
export class TenantOutboxConsumerService {
  private readonly logger = new Logger(TenantOutboxConsumerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogPort,
  ) {}

  async processPendingEvents(limit = 20): Promise<OutboxProcessingSummary> {
    const events = await this.prisma.outboxEvent.findMany({
      where: {
        aggregateType: 'tenant',
        status: 'PENDING',
        availableAt: { lte: new Date() },
      },
      take: limit,
      orderBy: { createdAt: 'asc' },
    });

    let succeeded = 0;
    let failed = 0;

    for (const event of events) {
      try {
        const payload = (event.payload ?? {}) as TenantOutboxPayload;
        const isSuspended = event.type === 'tenant.suspended';

        await this.auditLog.record({
          tenantId: event.tenantId,
          userId: payload.actorUserId ?? 'SYSTEM',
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
        });

        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: {
            status: 'PUBLISHED',
            publishedAt: new Date(),
            lastError: null,
          },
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

        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: {
            attempts: nextAttempts,
            status: isExhausted ? 'FAILED' : 'PENDING',
            lastError: err instanceof Error ? err.message : String(err),
            availableAt: nextAvailableAt,
          },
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
