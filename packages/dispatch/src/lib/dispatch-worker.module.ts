import { InjectQueue, Processor, WorkerHost, BullModule } from '@nestjs/bullmq';
import {
  Module,
  Injectable,
  Logger,
  type DynamicModule,
  type ModuleMetadata,
  type OnModuleInit,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Queue, type Job } from 'bullmq';
import { ApplicationError } from '@orca/shared';
import { DispatchModule } from './dispatch.module';
import { DispatchService } from './services/dispatch.service';
import { OrderCancellationService } from './services/order-cancellation.service';
import {
  DispatchRepository,
  type DispatchJobData,
} from './repositories/dispatch.repository';
import {
  DISPATCH_QUEUE,
  dispatchQueueJobId,
  dispatchFailure,
} from './domain/dispatch-state';

@Processor(DISPATCH_QUEUE, { autorun: false, concurrency: 4 })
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
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  constructor(
    private readonly repository: DispatchRepository,
    private readonly service: DispatchService,
    private readonly config: ConfigService,
    @InjectQueue(DISPATCH_QUEUE) private readonly queue: Queue<DispatchJobData>,
    private readonly cancellations: OrderCancellationService,
  ) {}
  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), 1000);
    this.timer.unref();
  }
  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
  private async enqueue(job: DispatchJobData, version: number): Promise<void> {
    await this.queue.add('label', job, {
      jobId: dispatchQueueJobId(job.tenantId, job.packageId, version),
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: 1000,
    });
  }
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.cancellations.sweep();
      if (this.config.get<string>('DISPATCH_ENABLED') !== 'true') return;
      for (const event of await this.repository.pendingEvents()) {
        if (!event.tenantId) continue;
        const payload = event.payload;
        const job = {
          tenantId: event.tenantId,
          packageId: event.aggregateId,
          eventId: event.id,
          ...(event.type === 'return.reverse_requested'
            ? { returnOrderId: event.aggregateId }
            : {}),
        };
        try {
          if (
            !payload ||
            typeof payload !== 'object' ||
            Array.isArray(payload) ||
            payload['version'] !== 1 ||
            (event.type === 'return.reverse_requested'
              ? payload['returnOrderId']
              : payload['packageId']) !== event.aggregateId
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
            error instanceof ApplicationError &&
            error.category === 'BUSINESS_RULE'
          ) {
            try {
              await this.repository.preparationFailed(job, code);
            } catch {
              /* Invalid evidence cannot authorize business writes. */
            }
          }
          this.logger.warn({
            event: 'dispatch_event_deferred',
            eventId: event.id,
            code,
          });
          await this.repository.deferEvent(event.id, code);
        }
      }
      for (const row of await this.repository.due())
        if (row.packingRecordId)
          await this.enqueue(
            {
              tenantId: row.tenantId,
              packageId: row.returnOrderId ?? row.packingRecordId,
              ...(row.returnOrderId
                ? { returnOrderId: row.returnOrderId }
                : {}),
            },
            row.version,
          );
    } catch {
      this.logger.warn({
        event: 'dispatch_relay_unavailable',
        code: 'DISPATCH.RELAY_UNAVAILABLE',
      });
    } finally {
      this.running = false;
    }
  }
}
@Module({
  imports: [ConfigModule, BullModule.registerQueue({ name: DISPATCH_QUEUE })],
  providers: [DispatchRelay, DispatchProcessor],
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
