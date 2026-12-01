import { InjectQueue } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Queue } from 'bullmq';

import { PrismaService } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';

import {
  ORDER_NORMALIZE_JOB,
  ORDER_NORMALIZE_QUEUE,
  ORDER_RECEIVED_EVENT,
  type NormalizeOrderJob,
} from '../domain/order-intake.types';

const ORDER_OUTBOX_FALLBACK_POLL_MS = 2_000;
const MAX_WAKEUP_DRAIN_CYCLES = 8;

/** The DB is the durable queue source. Redis outages keep events pending for replay. */
@Injectable()
export class OrderOutboxRelayService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(OrderOutboxRelayService.name);
  private timer: NodeJS.Timeout | null = null;
  private yieldTimer: NodeJS.Immediate | null = null;
  private unsubscribeWakeup?: () => void;
  private activeTick: Promise<void> | null = null;
  private wakeupQueued = false;
  private shuttingDown = false;
  constructor(
    private readonly db: PrismaService,
    @InjectQueue(ORDER_NORMALIZE_QUEUE)
    private readonly queue: Queue<NormalizeOrderJob>,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env['NODE_ENV'] === 'test' || process.env['JEST_WORKER_ID'])
      return;
    this.shuttingDown = false;
    this.unsubscribeWakeup = this.realtime?.subscribeWakeup(
      'order_outbox',
      () => {
        void this.tick();
      },
    );
    this.timer = setInterval(() => {
      void this.tick();
    }, ORDER_OUTBOX_FALLBACK_POLL_MS);
    this.timer.unref();
  }
  async onApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.timer) clearInterval(this.timer);
    if (this.yieldTimer) clearImmediate(this.yieldTimer);
    this.timer = null;
    this.yieldTimer = null;
    this.unsubscribeWakeup?.();
    this.unsubscribeWakeup = undefined;
    await this.activeTick;
  }

  private tick(): Promise<void> {
    if (this.shuttingDown) return Promise.resolve();
    this.wakeupQueued = true;
    if (this.activeTick) return this.activeTick;
    const run = this.drain().finally(() => {
      if (this.activeTick === run) this.activeTick = null;
      if (!this.shuttingDown && this.wakeupQueued) {
        this.yieldTimer = setImmediate(() => {
          this.yieldTimer = null;
          void this.tick();
        });
      }
    });
    this.activeTick = run;
    return run;
  }

  private async drain(): Promise<void> {
    let cycles = 0;
    try {
      while (
        !this.shuttingDown &&
        this.wakeupQueued &&
        cycles < MAX_WAKEUP_DRAIN_CYCLES
      ) {
        cycles += 1;
        this.wakeupQueued = false;
        await this.relay();
      }
    } catch {
      this.logger.error({
        event: 'order_outbox_relay_failed',
        code: 'ORDERS.RELAY_UNAVAILABLE',
      });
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
