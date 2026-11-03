import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Queue } from 'bullmq';

import { PrismaService } from '@orca/db';

import {
  ORDER_NORMALIZE_JOB,
  ORDER_NORMALIZE_QUEUE,
  ORDER_RECEIVED_EVENT,
  type NormalizeOrderJob,
} from '../domain/order-intake.types';

/** The DB is the durable queue source. Redis outages keep events pending for replay. */
@Injectable()
export class OrderOutboxRelayService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(OrderOutboxRelayService.name);
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  constructor(
    private readonly db: PrismaService,
    @InjectQueue(ORDER_NORMALIZE_QUEUE)
    private readonly queue: Queue<NormalizeOrderJob>,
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
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      await this.relay();
    } catch {
      this.logger.error({
        event: 'order_outbox_relay_failed',
        code: 'ORDERS.RELAY_UNAVAILABLE',
      });
    } finally {
      this.isRunning = false;
    }
  }

  async relay(): Promise<void> {
    await this.db.withSystemJobContext(
      'order_aggregate',
      'orders.update',
      (tx) => tx.$executeRaw`SELECT public.orca_rollup_order_events()`,
    );
    const events = await this.db.withSystemJobContext(
      ORDER_NORMALIZE_JOB,
      'outbox.read',
      (tx) =>
        tx.outboxEvent.findMany({
          where: {
            type: ORDER_RECEIVED_EVENT,
            status: 'PENDING',
            availableAt: { lte: new Date() },
          },
          orderBy: { createdAt: 'asc' },
          take: 50,
          select: { id: true, tenantId: true, aggregateId: true },
        }),
    );
    for (const event of events) {
      if (!event.tenantId)
        throw new Error('Order outbox tenant context is missing');
      await this.queue.add(
        'normalize',
        {
          eventId: event.id,
          tenantId: event.tenantId,
          orderId: event.aggregateId,
        },
        {
          jobId: event.id,
          attempts: 5,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: 1000,
          removeOnFail: false,
        },
      );
      // After Redis acknowledgement. A crash before this write resends the same stable job ID.
      await this.db.withSystemJobContext(
        ORDER_NORMALIZE_JOB,
        'outbox.update',
        (tx) =>
          tx.outboxEvent.updateMany({
            where: {
              id: event.id,
              type: ORDER_RECEIVED_EVENT,
              status: 'PENDING',
            },
            data: { status: 'PUBLISHED', publishedAt: new Date() },
          }),
      );
    }
  }
}
