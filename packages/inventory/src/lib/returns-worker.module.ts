import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { Queue, type Job, UnrecoverableError } from 'bullmq';
import { DbModule, PrismaService } from '@orca/db';
import { ApplicationError } from '@orca/shared';
const QUEUE = 'q.returns.ingest';
@Injectable()
export class ReturnsIngestService {
  constructor(private readonly db: PrismaService) {}
  async sweep(): Promise<number> {
    return this.db.withSystemJobContext(
      'returns_ingest',
      'returns.create',
      async (tx) => {
        const [result] = await tx.$queryRaw<
          { count: number }[]
        >`SELECT public.orca_return_sla_sweep() AS count`;
        return result?.count ?? 0;
      },
    );
  }
  async processOne(): Promise<string | null> {
    let eventId: string | undefined;
    try {
      return await this.db.withSystemJobContext(
        'returns_ingest',
        'returns.create',
        async (tx) => {
          const [next] = await tx.$queryRaw<
            { id: string | null }[]
          >`SELECT public.orca_failed_return_next() AS id`;
          if (!next?.id) return null;
          eventId = next.id;
          const [result] = await tx.$queryRaw<
            { id: string }[]
          >`SELECT public.orca_ingest_failed_return(${next.id}::uuid) AS id`;
          return result?.id ?? null;
        },
      );
    } catch (error) {
      if (eventId)
        await this.db.withSystemJobContext(
          'returns_ingest',
          'returns.create',
          (tx) =>
            tx.$executeRaw`SELECT public.orca_failed_return_failure(${eventId}::uuid)`,
        );
      throw new ApplicationError({
        category: 'CONFLICT',
        code: 'INVENTORY.RETURN_INGEST_FAILED',
        message:
          'The return source needs verification; retry is bounded independently of shipment fanout.',
        cause: error,
        retryable: true,
      });
    }
  }
}
@Injectable()
class ReturnsSchedule implements OnModuleInit {
  constructor(@InjectQueue(QUEUE) private readonly queue: Queue) {}
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'returns-ingest',
      { every: 5000 },
      {
        name: 'ingest',
        data: {},
        opts: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      },
    );
  }
}
@Processor(QUEUE, { concurrency: 1 })
class ReturnsProcessor extends WorkerHost {
  constructor(private readonly service: ReturnsIngestService) {
    super();
  }
  override async process(job: Job): Promise<number> {
    if (job.name !== 'ingest')
      throw new UnrecoverableError('INVENTORY.INVALID_RETURNS_JOB');
    await this.service.sweep();
    let processed = 0;
    for (let i = 0; i < 100; i++) {
      if (!(await this.service.processOne())) break;
      processed++;
    }
    return processed;
  }
}
@Module({
  imports: [DbModule, BullModule.registerQueue({ name: QUEUE })],
  providers: [ReturnsIngestService, ReturnsSchedule, ReturnsProcessor],
})
export class ReturnsWorkerModule {}
