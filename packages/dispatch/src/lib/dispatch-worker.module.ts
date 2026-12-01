import { InjectQueue, Processor, WorkerHost, BullModule } from '@nestjs/bullmq';
import {
  Module,
  Inject,
  Injectable,
  Logger,
  Optional,
  type DynamicModule,
  type ModuleMetadata,
  type OnModuleInit,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Queue, type Job } from 'bullmq';
import {
  ApplicationError,
  RealtimeEventBusPort,
  parseRedisConnection,
} from '@orca/shared';
import { DispatchModule } from './dispatch.module';
import { DispatchService } from './services/dispatch.service';
import { OrderCancellationService } from './services/order-cancellation.service';
import {
  DispatchRepository,
  type DispatchEventScan,
  type DispatchJobData,
} from './repositories/dispatch.repository';
import {
  DISPATCH_QUEUE,
  dispatchQueueJobId,
  dispatchFailure,
} from './domain/dispatch-state';

const DISPATCH_PAGE_SIZE = 25;
const DISPATCH_RELAY_CONCURRENCY = 4;
const DISPATCH_HOT_POLL_MS = 1_000;
const DISPATCH_CANCELLATION_POLL_MS = 5_000;
const MAX_WAKEUP_DRAIN_CYCLES = 8;
const DISPATCH_RELAY_UNAVAILABLE = 'DISPATCH.RELAY_UNAVAILABLE';
type PendingDispatchEvent = Awaited<
  ReturnType<DispatchRepository['pendingEvents']>
>[number];

@Injectable()
export class DispatchRelayQueue
  extends Queue<DispatchJobData>
  implements OnModuleDestroy
{
  constructor(
    config: ConfigService,
    @InjectQueue(DISPATCH_QUEUE) queue: Queue<DispatchJobData>,
  ) {
    super(DISPATCH_QUEUE, {
      prefix: queue.opts.prefix,
      connection: {
        ...parseRedisConnection(config.getOrThrow<string>('REDIS_URL')),
        enableOfflineQueue: false,
        autoResendUnfulfilledCommands: false,
        commandTimeout: 5000,
        maxRetriesPerRequest: 1,
      },
      // The registered queue and consumer keep the normal readiness/version
      // checks. This producer must reject an add while Redis is unavailable.
      skipWaitingForReady: true,
      skipVersionCheck: true,
      skipMetasUpdate: true,
    });
    const logger = new Logger(DispatchRelayQueue.name);
    this.on('error', () =>
      logger.warn({
        event: 'dispatch_relay_redis_unavailable',
        code: DISPATCH_RELAY_UNAVAILABLE,
      }),
    );
  }

  onModuleDestroy(): Promise<void> {
    return this.close();
  }
}

@Processor(DISPATCH_QUEUE, {
  autorun: false,
  concurrency: 4,
  lockDuration: 60_000,
})
@Injectable()
export class DispatchProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(DispatchProcessor.name);
  constructor(
    private readonly service: DispatchService,
    private readonly config: ConfigService,
  ) {
    super();
  }
  onApplicationBootstrap(): void {
    if (this.config.get<string>('DISPATCH_ENABLED') === 'true')
      void this.worker.run().catch(() =>
        this.logger.error({
          event: 'dispatch_worker_stopped',
          code: 'DISPATCH.WORKER_UNAVAILABLE',
        }),
      );
  }
  override async process(job: Job<DispatchJobData>): Promise<void> {
    if (this.config.get<string>('DISPATCH_ENABLED') !== 'true')
      throw dispatchFailure('DISPATCH_DISABLED');
    await this.service.process(job.data);
  }
}
@Injectable()
export class DispatchRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DispatchRelay.name);
  private hotTimer: ReturnType<typeof setInterval> | undefined;
  private cancellationTimer: ReturnType<typeof setInterval> | undefined;
  private yieldTimer: ReturnType<typeof setImmediate> | undefined;
  private unsubscribeWakeup: (() => void) | undefined;
  private activeTick: Promise<void> | null = null;
  private pendingOutbox = false;
  private pendingDue = false;
  private pendingCancellations = false;
  private shuttingDown = false;
  private pendingScan: DispatchEventScan | undefined;
  constructor(
    private readonly repository: DispatchRepository,
    private readonly service: DispatchService,
    private readonly config: ConfigService,
    @Inject(DispatchRelayQueue) private readonly queue: Queue<DispatchJobData>,
    private readonly cancellations: OrderCancellationService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  onModuleInit(): void {
    this.shuttingDown = false;
    this.unsubscribeWakeup = this.realtime?.subscribeWakeup(
      'dispatch_relay',
      () => {
        void this.scheduleRun({ outbox: true });
      },
    );
    this.hotTimer = setInterval(
      () => void this.scheduleRun({ outbox: true, due: true }),
      DISPATCH_HOT_POLL_MS,
    );
    this.hotTimer.unref();
    this.cancellationTimer = setInterval(
      () => void this.scheduleRun({ cancellations: true }),
      DISPATCH_CANCELLATION_POLL_MS,
    );
    this.cancellationTimer.unref();
  }
  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.hotTimer) clearInterval(this.hotTimer);
    if (this.cancellationTimer) clearInterval(this.cancellationTimer);
    if (this.yieldTimer) clearImmediate(this.yieldTimer);
    this.hotTimer = undefined;
    this.cancellationTimer = undefined;
    this.yieldTimer = undefined;
    this.unsubscribeWakeup?.();
    this.unsubscribeWakeup = undefined;
    await this.activeTick;
  }
  private async enqueue(job: DispatchJobData, version: number): Promise<void> {
    await this.queue.add('label', job, {
      jobId: dispatchQueueJobId(job.tenantId, job.packageId, version),
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: 1000,
    });
  }
  private async publishEvent(event: PendingDispatchEvent): Promise<void> {
    if (!event.tenantId) return;
    const reverse = event.type === 'return.reverse_requested';
    const payload = event.payload;
    const job: DispatchJobData = {
      tenantId: event.tenantId,
      packageId: event.aggregateId,
      eventId: event.id,
      ...(reverse ? { returnOrderId: event.aggregateId } : {}),
    };

    try {
      if (
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        payload['version'] !== 1 ||
        payload[reverse ? 'returnOrderId' : 'packageId'] !== event.aggregateId
      )
        throw dispatchFailure('INVALID_PACKED_EVENT');
      const intent = await this.service.prepare(job);
      await this.enqueue(job, intent.version);
      await this.repository.markEnqueued(job, event.id);
    } catch (error) {
      const code =
        error instanceof ApplicationError
          ? error.code
          : 'DISPATCH.RELAY_FAILURE';
      if (
        !reverse &&
        code.startsWith('DISPATCH.AUTO_COD_') &&
        event.attempts >= 3
      ) {
        try {
          await this.repository.preparationFailed(job, code, event.id);
          return;
        } catch {
          this.logger.warn({
            event: 'dispatch_preparation_failure_not_recorded',
            eventId: event.id,
            code: DISPATCH_RELAY_UNAVAILABLE,
          });
        }
      }
      if (
        error instanceof ApplicationError &&
        error.category === 'BUSINESS_RULE'
      ) {
        await this.repository.preparationFailed(job, code).catch(() =>
          this.logger.warn({
            event: 'dispatch_preparation_failure_not_recorded',
            eventId: event.id,
            code: DISPATCH_RELAY_UNAVAILABLE,
          }),
        );
      }
      try {
        await this.repository.deferEvent(event.id, code);
        this.logger.warn({
          event: 'dispatch_event_deferred',
          eventId: event.id,
          code,
        });
      } catch {
        this.logger.warn({
          event: 'dispatch_event_defer_failed',
          eventId: event.id,
          code: DISPATCH_RELAY_UNAVAILABLE,
        });
      }
    }
  }

  private async scanPendingEvents(): Promise<void> {
    const scan = this.pendingScan ?? { createdThrough: new Date() };
    const events = await this.repository.pendingEvents(
      DISPATCH_PAGE_SIZE,
      scan,
    );
    for (
      let index = 0;
      index < events.length;
      index += DISPATCH_RELAY_CONCURRENCY
    ) {
      await Promise.all(
        events
          .slice(index, index + DISPATCH_RELAY_CONCURRENCY)
          .map((event) => this.publishEvent(event)),
      );
    }
    const last = events.at(-1);
    // Finish a bounded scan before coming back to rows still eligible at its head.
    this.pendingScan =
      last && events.length === DISPATCH_PAGE_SIZE
        ? { createdThrough: scan.createdThrough, afterId: last.id }
        : undefined;
  }

  private async scanDueShipments(): Promise<void> {
    for (const row of await this.repository.due()) {
      if (!row.packingRecordId) continue;
      await this.enqueue(
        {
          tenantId: row.tenantId,
          packageId: row.returnOrderId ?? row.packingRecordId,
          ...(row.returnOrderId ? { returnOrderId: row.returnOrderId } : {}),
        },
        row.version,
      ).catch(() =>
        this.logger.warn({
          event: 'dispatch_due_enqueue_failed',
          shipmentId: row.id,
          code: DISPATCH_RELAY_UNAVAILABLE,
        }),
      );
    }
  }

  private phaseUnavailable(phase: 'cancellations' | 'outbox' | 'due'): void {
    this.logger.warn({
      event: 'dispatch_relay_unavailable',
      phase,
      code: DISPATCH_RELAY_UNAVAILABLE,
    });
  }

  async tick(): Promise<void> {
    await this.scheduleRun({
      cancellations: true,
      outbox: true,
      due: true,
    });
  }

  private scheduleRun(scope: {
    cancellations?: boolean;
    outbox?: boolean;
    due?: boolean;
  }): Promise<void> {
    if (this.shuttingDown) return Promise.resolve();
    if (scope.cancellations) this.pendingCancellations = true;
    if (scope.outbox) this.pendingOutbox = true;
    if (scope.due) this.pendingDue = true;
    if (this.activeTick) return this.activeTick;
    const run = this.drain().finally(() => {
      if (this.activeTick === run) this.activeTick = null;
      if (
        !this.shuttingDown &&
        (this.pendingCancellations || this.pendingOutbox || this.pendingDue)
      ) {
        this.yieldTimer = setImmediate(() => {
          this.yieldTimer = undefined;
          void this.scheduleRun({});
        });
      }
    });
    this.activeTick = run;
    return run;
  }

  private async drain(): Promise<void> {
    let cycles = 0;
    while (
      !this.shuttingDown &&
      cycles < MAX_WAKEUP_DRAIN_CYCLES &&
      (this.pendingCancellations || this.pendingOutbox || this.pendingDue)
    ) {
      cycles += 1;
      const runCancellations = this.pendingCancellations;
      const runOutbox = this.pendingOutbox;
      const runDue = this.pendingDue;
      this.pendingCancellations = false;
      this.pendingOutbox = false;
      this.pendingDue = false;
      if (runCancellations) {
        await this.cancellations
          .sweep()
          .catch(() => this.phaseUnavailable('cancellations'));
      }
      if (this.config.get<string>('DISPATCH_ENABLED') !== 'true') continue;
      if (runOutbox) {
        await this.scanPendingEvents().catch(() =>
          this.phaseUnavailable('outbox'),
        );
      }
      if (runDue) {
        await this.scanDueShipments().catch(() => this.phaseUnavailable('due'));
      }
    }
  }
}
@Module({
  imports: [ConfigModule, BullModule.registerQueue({ name: DISPATCH_QUEUE })],
  providers: [DispatchRelayQueue, DispatchRelay, DispatchProcessor],
})
export class DispatchWorkerModule {
  static register(options: {
    imports: NonNullable<ModuleMetadata['imports']>;
  }): DynamicModule {
    return {
      module: DispatchWorkerModule,
      imports: [DispatchModule.register(options)],
    };
  }
}
