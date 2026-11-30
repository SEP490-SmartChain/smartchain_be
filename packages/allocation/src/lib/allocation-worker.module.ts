import {
  InjectQueue,
  Processor,
  WorkerHost,
  BullModule,
  OnWorkerEvent,
} from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  Module,
  Optional,
  type DynamicModule,
  type ModuleMetadata,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { PrismaService, DbModule } from '@orca/db';
import { ApplicationError, RealtimeEventBusPort } from '@orca/shared';
import { AllocationModule } from './allocation.module';
import { AllocationService } from './services/allocation.service';
import { PickWaveRequestService } from './services/pick-wave-request.service';

const QUEUE = 'q.order.allocate';
const WAVE_QUEUE = 'q.pick.wave';
@Processor(WAVE_QUEUE, { concurrency: 1 })
export class PickWaveProcessor extends WorkerHost {
  constructor(private readonly requests: PickWaveRequestService) {
    super();
  }
  override async process(job: Job<{ requestId: string }>): Promise<void> {
    try {
      await this.requests.process(job.data.requestId);
    } catch (error) {
      if (error instanceof ApplicationError && !error.retryable)
        throw new UnrecoverableError(error.code);
      throw error;
    }
  }
  @OnWorkerEvent('failed') async failed(
    job: Job<{ requestId: string }> | undefined,
    error: Error,
  ): Promise<void> {
    if (
      job &&
      (error instanceof UnrecoverableError ||
        job.attemptsMade >= (job.opts.attempts ?? 1))
    )
      await this.requests.fail(job.data.requestId);
  }
}
interface AllocateJob {
  tenantId: string;
  orderId: string;
}
@Processor(QUEUE, { concurrency: 1 })
export class AllocationProcessor extends WorkerHost {
  constructor(private readonly allocation: AllocationService) {
    super();
  }
  override async process(job: Job<AllocateJob>): Promise<void> {
    if (
      !/^[a-f0-9-]{36}$/i.test(job.data.tenantId) ||
      !/^[a-f0-9-]{36}$/i.test(job.data.orderId)
    )
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'ALLOCATION.INVALID_JOB',
        message: 'Scoped order identifiers are required.',
      });
    try {
      await this.allocation.allocate(job.data.tenantId, job.data.orderId);
    } catch (error) {
      if (
        error instanceof ApplicationError &&
        !error.retryable &&
        !['INVENTORY.CONTENTION'].includes(error.code)
      )
        throw new UnrecoverableError(error.code);
      throw error;
    }
  }
  @OnWorkerEvent('failed') async failed(
    job: Job<AllocateJob> | undefined,
    error: Error,
  ): Promise<void> {
    if (
      job &&
      (error instanceof UnrecoverableError ||
        job.attemptsMade >= (job.opts.attempts ?? 1))
    )
      await this.allocation.fail(job.data.tenantId, job.data.orderId);
  }
}
@Injectable()
export class AllocationRelay
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private timer: NodeJS.Timeout | null = null;
  private unsubscribeWaveWakeup?: () => void;
  private waveRelayInFlight: Promise<void> | null = null;
  private running = false;
  private readonly logger = new Logger(AllocationRelay.name);
  constructor(
    private readonly db: PrismaService,
    @InjectQueue(QUEUE) private readonly queue: Queue<AllocateJob>,
    @InjectQueue(WAVE_QUEUE)
    private readonly waves: Queue<{ requestId: string }>,
    private readonly requests: PickWaveRequestService,
    private readonly config: ConfigService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  onApplicationBootstrap(): void {
    if (process.env['NODE_ENV'] === 'test' || process.env['JEST_WORKER_ID'])
      return;
    this.unsubscribeWaveWakeup = this.realtime?.subscribeWakeup(
      'pick_wave',
      () => {
        void this.wakeWaveRelay();
      },
    );
    this.timer = setInterval(() => {
      void this.tick();
    }, 5000);
    this.timer.unref();
  }
  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.unsubscribeWaveWakeup?.();
  }
  async relay(): Promise<void> {
    await this.db.withSystemJobContext(
      'allocation_relay',
      'outbox.read',
      (tx) => tx.$executeRaw`SELECT public.orca_pack_billing_relay()`,
    );
    await this.db.withSystemJobContext(
      'allocation_relay',
      'outbox.read',
      (tx) => tx.$executeRaw`SELECT public.orca_pick_billing_relay()`,
    );
    await this.relayWaves();
    const events = await this.db.withSystemJobContext(
      'allocation_relay',
      'outbox.read',
      (tx) =>
        tx.$queryRaw<
          { id: string; tenant_id: string; order_id: string }[]
        >`SELECT * FROM public.orca_allocation_events()`,
    );
    for (const event of events) {
      await this.queue.add(
        'allocate',
        { tenantId: event.tenant_id, orderId: event.order_id },
        {
          jobId: `${event.id}-${event.order_id}`,
          attempts: 5,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: 1000,
          removeOnFail: false,
        },
      );
      await this.db.withSystemJobContext(
        'allocation_relay',
        'outbox.read',
        (tx) =>
          tx.$executeRaw`SELECT public.orca_allocation_target_sent(${event.id}::uuid,${event.order_id}::uuid)`,
      );
    }
    // Durable delivery cursors let later orders progress even if earlier orders
    // remain BACKORDER after a partial replenishment.
    if (events.length < 100)
      for (const id of new Set(events.map((e) => e.id)))
        await this.db.withSystemJobContext(
          'allocation_relay',
          'outbox.read',
          (tx) =>
            tx.$executeRaw`SELECT public.orca_allocation_ack(${id}::uuid)`,
        );
    await this.db.withSystemJobContext(
      'allocation_relay',
      'outbox.read',
      (tx) =>
        tx.$executeRaw`SELECT public.orca_backorder_reminders(${this.reminderDays()}::integer)`,
    );
  }

  private relayWaves(): Promise<void> {
    this.waveRelayInFlight ??= this.enqueuePendingWaves().finally(() => {
      this.waveRelayInFlight = null;
    });
    return this.waveRelayInFlight;
  }

  private async wakeWaveRelay(): Promise<void> {
    try {
      // A request may have committed after the current scan read its snapshot.
      await this.waveRelayInFlight;
      await this.relayWaves();
    } catch {
      this.logger.error({
        event: 'pick_wave_relay_failed',
        code: 'PICK.QUEUE_UNAVAILABLE',
      });
    }
  }

  private async enqueuePendingWaves(): Promise<void> {
    for (const request of await this.requests.pending()) {
      const existing = await this.waves.getJob(request.id);
      if (existing) {
        const state = await existing.getState();
        // A terminal callback may have lost its DB connection. Reconcile from
        // durable queue evidence before attempting another delivery with this ID.
        if (state === 'failed' || state === 'completed')
          await this.requests.fail(request.id);
        continue;
      }
      await this.waves.add(
        'create-wave',
        { requestId: request.id },
        {
          jobId: request.id,
          attempts: 5,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: 1000,
          removeOnFail: false,
        },
      );
    }
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.relay();
    } catch {
      this.logger.error({
        event: 'allocation_relay_failed',
        code: 'ALLOCATION.RELAY_UNAVAILABLE',
      });
    } finally {
      this.running = false;
    }
  }
  private reminderDays(): number {
    const days = Number(this.config.get<string>('BACKORDER_MAX_DAYS') ?? 7);
    if (!Number.isInteger(days) || days < 1 || days > 365)
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'ALLOCATION.INVALID_REMINDER_CONFIG',
        message: 'BACKORDER_MAX_DAYS must be between 1 and 365.',
      });
    return days;
  }
}
@Module({
  imports: [
    DbModule,
    BullModule.registerQueue({ name: QUEUE }, { name: WAVE_QUEUE }),
  ],
  providers: [AllocationProcessor, PickWaveProcessor, AllocationRelay],
})
export class AllocationWorkerModule {
  static register(
    imports: NonNullable<ModuleMetadata['imports']>,
  ): DynamicModule {
    return {
      module: AllocationWorkerModule,
      imports: [AllocationModule.register(imports)],
    };
  }
}
