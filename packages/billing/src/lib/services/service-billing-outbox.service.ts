import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';

import { PrismaService } from '@orca/db';
import {
  ApplicationError,
  SERVICE_FEE_UNITS,
  type RecordServiceFee,
  type ServiceFeeType,
} from '@orca/shared';

import { BillingFacade } from './billing-facade.service';
import { commercialError } from '../domain/commercial.errors';

@Injectable()
export class ServiceBillingOutboxService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ServiceBillingOutboxService.name);
  private timer: NodeJS.Timeout | null = null;
  private isProcessing = false;
  constructor(
    private readonly db: PrismaService,
    private readonly billing: BillingFacade,
  ) {}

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
    if (this.isProcessing) return;
    this.isProcessing = true;
    try {
      await this.processOne();
    } catch (error) {
      this.logger.error({
        event: 'service_billing_failed',
        code:
          error instanceof ApplicationError
            ? error.code
            : 'COMMERCIAL.BILLING_WORKER_FAILED',
      });
    } finally {
      this.isProcessing = false;
    }
  }

  async processOne(): Promise<boolean> {
    const rows = await this.db.withSystemJobContext(
      'service_billing_outbox',
      'outbox.read',
      (tx) =>
        tx.outboxEvent.findMany({
          where: {
            type: 'billing.service_requested',
            aggregateType: 'service_usage',
            status: 'PENDING',
            availableAt: { lte: new Date() },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 1,
        }),
    );
    const source = rows[0];
    if (!source) return false;
    try {
      const payload = source.payload;
      if (
        !source.tenantId ||
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        typeof payload['type'] !== 'string' ||
        !Object.hasOwn(SERVICE_FEE_UNITS, payload['type']) ||
        typeof payload['qty'] !== 'string' ||
        typeof payload['refType'] !== 'string' ||
        typeof payload['refId'] !== 'string'
      )
        throw commercialError(
          'BILLING_SOURCE_MALFORMED',
          'The durable service billing source needs operator review.',
          'VALIDATION',
        );
      // Runtime fee membership is verified immediately above.
      const input: RecordServiceFee = {
        tenantId: source.tenantId,
        type: payload['type'] as ServiceFeeType,
        qty: payload['qty'],
        refType: payload['refType'],
        refId: payload['refId'],
      };
      await this.billing.record(input, { sourceEventId: source.id });
    } catch (error) {
      await this.db.withSystemJobContext(
        'service_billing_outbox',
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
                  : 'COMMERCIAL.BILLING_WORKER_FAILED',
            },
          }),
        {
          ...(source.tenantId ? { tenantId: source.tenantId } : {}),
          jobId: source.id,
        },
      );
    }
    return true;
  }
}
