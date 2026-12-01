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
const HOT_FALLBACK_POLL_MS = 2_000;
const MAINTENANCE_POLL_MS = 30_000;
const MAX_WAKEUP_DRAIN_CYCLES = 8;
@Processor(WAVE_QUEUE, { concurrency: 2 })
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
@Processor(QUEUE, { concurrency: 3 })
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
  private hotTimer: NodeJS.Timeout | null = null;
  private maintenanceTimer: NodeJS.Timeout | null = null;
  private yieldTimer: NodeJS.Immediate | null = null;
  private unsubscribeAllocationWakeup?: () => void;
  private unsubscribeWaveWakeup?: () => void;
  private activeTick: Promise<void> | null = null;
  private pendingWaves = false;
  private pendingAllocations = false;
  private pendingMaintenance = false;
  private shuttingDown = false;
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
    this.shuttingDown = false;
    this.unsubscribeAllocationWakeup = this.realtime?.subscribeWakeup(
      'allocation_relay',
      () => {
        void this.scheduleRun({ allocations: true });
      },
    );
    this.unsubscribeWaveWakeup = this.realtime?.subscribeWakeup(
      'pick_wave',
      () => {
        void this.scheduleRun({ waves: true });
      },
    );
    this.hotTimer = setInterval(() => {
      void this.scheduleRun({ waves: true, allocations: true });
    }, HOT_FALLBACK_POLL_MS);
    this.hotTimer.unref();
    this.maintenanceTimer = setInterval(() => {
      void this.scheduleRun({ maintenance: true });
    }, MAINTENANCE_POLL_MS);
    this.maintenanceTimer.unref();
    void this.scheduleRun({ maintenance: true });
  }
  async onApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.hotTimer) clearInterval(this.hotTimer);
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
    if (this.yieldTimer) clearImmediate(this.yieldTimer);
    this.hotTimer = null;
    this.maintenanceTimer = null;
    this.yieldTimer = null;
    this.unsubscribeAllocationWakeup?.();
    this.unsubscribeWaveWakeup?.();
    this.unsubscribeAllocationWakeup = undefined;
    this.unsubscribeWaveWakeup = undefined;
    await this.activeTick;
  }
  async relay(): Promise<void> {
    await this.relayMaintenance();
    await this.relayPickWaves();
    await this.relayAllocations();
  }
  async relayPickWaves(): Promise<void> {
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
  async relayAllocations(): Promise<void> {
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
  }
  async relayMaintenance(): Promise<void> {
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
    await this.db.withSystemJobContext(
      'allocation_relay',
      'outbox.read',
      (tx) =>
        tx.$executeRaw`SELECT public.orca_backorder_reminders(${this.reminderDays()}::integer)`,
    );
  }
  private scheduleRun(scope: {
    waves?: boolean;
    allocations?: boolean;
    maintenance?: boolean;
  }): Promise<void> {
    if (this.shuttingDown) return Promise.resolve();
    if (scope.waves) this.pendingWaves = true;
    if (scope.allocations) this.pendingAllocations = true;
    if (scope.maintenance) this.pendingMaintenance = true;
    if (this.activeTick) return this.activeTick;
    const run = this.drain().finally(() => {
      if (this.activeTick === run) this.activeTick = null;
      if (
        !this.shuttingDown &&
        (this.pendingWaves ||
          this.pendingAllocations ||
          this.pendingMaintenance)
      ) {
        this.yieldTimer = setImmediate(() => {
          this.yieldTimer = null;
          void this.scheduleRun({});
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
        cycles < MAX_WAKEUP_DRAIN_CYCLES &&
        (this.pendingWaves ||
          this.pendingAllocations ||
          this.pendingMaintenance)
      ) {
        cycles += 1;
        const runWaves = this.pendingWaves;
        const runAllocations = this.pendingAllocations;
        const runMaintenance = this.pendingMaintenance;
        this.pendingWaves = false;
        this.pendingAllocations = false;
        this.pendingMaintenance = false;
        if (runWaves) await this.relayPickWaves();
        if (runAllocations) await this.relayAllocations();
        if (runMaintenance) await this.relayMaintenance();
      }
    } catch {
      this.logger.error({
        event: 'allocation_relay_failed',
        code: 'ALLOCATION.RELAY_UNAVAILABLE',
      });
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
