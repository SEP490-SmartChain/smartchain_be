import { randomUUID } from 'node:crypto';

import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';

import { PrismaService } from '@orca/db';
import { ApplicationError } from '@orca/shared';

@Injectable()
export class ReceiptBillingProducerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ReceiptBillingProducerService.name);
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  constructor(private readonly db: PrismaService) {}

  onApplicationBootstrap(): void {
    if (process.env['NODE_ENV'] === 'test' || process.env['JEST_WORKER_ID'])
      return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 5000);
    this.timer.unref();
  }
  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }
  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.processOne();
    } catch (error) {
      this.logger.error({
        event: 'receipt_billing_source_failed',
        code:
          error instanceof ApplicationError
            ? error.code
            : 'INBOUND.CARTONS_WORKER_FAILED',
      });
    } finally {
      this.busy = false;
    }
  }

  async processOne(): Promise<boolean> {
    const sources = await this.db.withSystemJobContext(
      'receipt_billing',
      'outbox.read',
      (tx) =>
        tx.outboxEvent.findMany({
          where: {
            type: 'inbound.cartons_confirmed',
            aggregateType: 'receipt_cartons',
            status: 'PENDING',
            availableAt: { lte: new Date() },
          },
          select: { id: true, tenantId: true, attempts: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 1,
        }),
    );
    const source = sources[0];
    if (!source?.tenantId) return false;
    try {
      await this.produce(source.id, source.tenantId);
    } catch (error) {
      await this.db.withSystemJobContext(
        'receipt_billing',
        'outbox.update',
        (tx) =>
          tx.outboxEvent.updateMany({
            where: {
              id: source.id,
              tenantId: source.tenantId,
              status: 'PENDING',
              attempts: source.attempts,
            },
            data: {
              attempts: { increment: 1 },
              status:
                (error instanceof ApplicationError && !error.retryable) ||
                source.attempts >= 4
                  ? 'FAILED'
                  : 'PENDING',
              availableAt: new Date(
                Date.now() +
                  Math.min(300000, 5000 * 2 ** source.attempts) +
                  (Number.parseInt(source.id.slice(0, 4), 16) % 1000),
              ),
              lastError:
                error instanceof ApplicationError
                  ? error.code
                  : 'INBOUND.CARTONS_WORKER_FAILED',
            },
          }),
        { jobId: source.id, tenantId: source.tenantId },
      );
    }
    return true;
  }

  async produce(sourceEventId: string, tenantId: string): Promise<boolean> {
    return this.db.withSystemJobContext(
      'receipt_billing',
      'outbox.update',
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM outbox_events WHERE id=${sourceEventId}::uuid AND tenant_id=${tenantId}::uuid FOR UPDATE`;
        const event = await tx.outboxEvent.findFirst({
          where: {
            id: sourceEventId,
            tenantId,
            type: 'inbound.cartons_confirmed',
            aggregateType: 'receipt_cartons',
            status: 'PENDING',
          },
        });
        if (!event) return false;
        const confirmation = await tx.receiptCartonConfirmation.findFirst({
          where: {
            id: event.aggregateId,
            sourceEventId,
            tenantId,
            warehouseId: event.warehouseId ?? undefined,
          },
        });
        if (!confirmation)
          throw new ApplicationError({
            category: 'CONFLICT',
            code: 'INBOUND.CARTONS_SOURCE_UNAVAILABLE',
            message: 'The committed carton confirmation is unavailable.',
          });
        const payload = confirmation.billingSource;
        if (!payload || typeof payload !== 'object' || Array.isArray(payload))
          throw new ApplicationError({
            category: 'CONFLICT',
            code: 'INBOUND.CARTONS_SOURCE_UNAVAILABLE',
            message: 'The committed carton source needs operator review.',
          });
        if (confirmation.actualCartonCount > 0) {
          // SQL validates the entire snapshot against the source; retries retain its business identity.
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                ownerScope: 'TENANT',
                tenantId,
                warehouseId: confirmation.warehouseId,
                aggregateType: 'service_usage',
                aggregateId: confirmation.id,
                type: 'billing.service_requested',
                schemaVersion: 1,
                payload,
              },
            ],
            skipDuplicates: true,
          });
        }
        await tx.outboxEvent.updateMany({
          where: { id: event.id, tenantId, status: 'PENDING' },
          data: {
            status: 'PUBLISHED',
            publishedAt: new Date(),
            lastError: null,
          },
        });
        return true;
      },
      { jobId: sourceEventId, tenantId },
    );
  }
}
