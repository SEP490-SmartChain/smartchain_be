import { BullModule, InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { DbModule, PrismaService } from '@orca/db';
import { operationsRecoveryResult } from '@orca/shared';
import { OperationsQueueReader } from './domain/operations-queue';
import { RedisOperationsQueueReader } from './services/operations-queue-reader.service';

const queues = [
  'q.order.normalize',
  'q.order.allocate',
  'q.shipment.label',
  'q.pick.wave',
] as const;
@Injectable()
export class OperationsWorkerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(OperationsWorkerService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  constructor(
    private readonly db: PrismaService,
    private readonly reader: OperationsQueueReader,
    @InjectQueue('q.order.normalize') private readonly normalize: Queue,
    @InjectQueue('q.order.allocate') private readonly allocate: Queue,
    @InjectQueue('q.shipment.label') private readonly dispatch: Queue,
    @InjectQueue('q.pick.wave') private readonly wave: Queue,
  ) {}
  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      void this.tick();
    }, 15000);
    this.timer.unref();
    void this.tick();
  }
  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.collect();
    } catch {
      this.logger.warn({ code: 'OPERATIONS.COLLECTOR_UNAVAILABLE' });
    }
    try {
      await this.relay();
    } catch {
      this.logger.warn({ code: 'OPERATIONS.RELAY_UNAVAILABLE' });
    } finally {
      this.running = false;
    }
  }
  async collect(): Promise<void> {
    await this.db.withSystemJobContext(
      'exception_collect',
      'exception.create',
      (tx) => tx.$executeRaw`SELECT public.orca_operations_collect_sources()`,
    );
    let scan: Awaited<ReturnType<OperationsQueueReader['scan']>>;
    try {
      scan = await this.reader.scan();
    } catch {
      await this.db.withSystemJobContext(
        'exception_collect',
        'exception.create',
        (tx) =>
          tx.$executeRaw`SELECT public.orca_operations_collection_health('UNAVAILABLE',0)`,
      );
      return;
    }
    await this.db.withSystemJobContext(
      'exception_collect',
      'exception.create',
      async (tx) => {
        await tx.$executeRaw`SELECT public.orca_operations_collect_jobs(${JSON.stringify(scan.jobs)}::jsonb)`;
        await tx.$executeRaw`SELECT public.orca_operations_collection_health(${scan.status},${scan.queuesScanned}::integer)`;
      },
    );
  }
  async relay(): Promise<void> {
    const events = await this.db.withSystemJobContext(
      'exception_retry_relay',
      'outbox.read',
      (tx) =>
        tx.$queryRaw<
          { id: string; job: unknown }[]
        >`SELECT * FROM public.orca_operations_pending_retries()`,
    );
    for (const event of events) {
      let published = false;
      try {
        const job = operationsRecoveryResult(event.job);
        const queue =
          job.kind === 'NORMALIZE'
            ? this.normalize
            : job.kind === 'ALLOCATE'
              ? this.allocate
              : job.kind === 'DISPATCH'
                ? this.dispatch
                : this.wave;
        const { kind, ...payload } = job;
        await queue.add(
          `operations-${kind.toLowerCase()}`,
          kind === 'NORMALIZE' ? { ...payload, eventId: event.id } : payload,
          {
            jobId: `ops-${event.id}`,
            attempts: 5,
            backoff: { type: 'exponential', delay: 1000 },
            removeOnComplete: { age: 86400, count: 1000 },
            removeOnFail: false,
          },
        );
        published = true;
      } catch {
        this.logger.warn({ code: 'OPERATIONS.RETRY_QUEUE_UNAVAILABLE' });
      }
      await this.db.withSystemJobContext(
        'exception_retry_relay',
        'outbox.update',
        (tx) =>
          tx.$executeRaw`SELECT public.orca_operations_retry_published(${event.id}::uuid,${published})`,
      );
    }
  }
}
@Module({
  imports: [
    DbModule,
    ConfigModule,
    BullModule.registerQueue(...queues.map((name) => ({ name }))),
  ],
  providers: [
    OperationsWorkerService,
    { provide: OperationsQueueReader, useClass: RedisOperationsQueueReader },
  ],
})
export class OperationsWorkerModule {}
