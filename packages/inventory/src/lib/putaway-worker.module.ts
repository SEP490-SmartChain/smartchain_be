import { InjectQueue, BullModule, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnModuleInit } from '@nestjs/common';
import { Queue, type Job, UnrecoverableError } from 'bullmq';

import { DbModule } from '@orca/db';

import { PLAN_PUTAWAY_RECORD } from './putaway-planning-queue.service';
import { InventoryClock } from './adapters/inventory-clock';
import {
  PutawayPlanningService,
  PUTAWAY_QUEUE,
  type PutawayPlanningResult,
} from './services/putaway-planning.service';

@Injectable()
export class PutawayPlanningSchedule implements OnModuleInit {
  constructor(@InjectQueue(PUTAWAY_QUEUE) private readonly queue: Queue) {}
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'inbound-putaway-minute',
      { every: 15_000 },
      {
        name: 'plan',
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

@Processor(PUTAWAY_QUEUE, { concurrency: 1 })
export class PutawayPlanningProcessor extends WorkerHost {
  private readonly logger = new Logger(PutawayPlanningProcessor.name);
  constructor(private readonly planner: PutawayPlanningService) {
    super();
  }
  override async process(
    job: Job,
  ): Promise<
    { planned: number; capacityRequired: number } | PutawayPlanningResult
  > {
    if (job.name === PLAN_PUTAWAY_RECORD) {
      const data: unknown = job.data;
      const uuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (
        typeof data !== 'object' ||
        data === null ||
        Object.keys(data).length !== 2 ||
        !('receivingRecordId' in data) ||
        typeof data.receivingRecordId !== 'string' ||
        !uuid.test(data.receivingRecordId) ||
        !('tenantId' in data) ||
        typeof data.tenantId !== 'string' ||
        !uuid.test(data.tenantId)
      ) {
        throw new UnrecoverableError('Invalid inbound putaway record job');
      }
      return this.planner.generate(data.receivingRecordId, data.tenantId);
    }
    if (
      job.name !== 'plan' ||
      !job.data ||
      typeof job.data !== 'object' ||
      Array.isArray(job.data) ||
      Object.keys(job.data).length !== 0
    )
      throw new UnrecoverableError('Unknown inbound putaway job');
    const result = await this.planner.sweep();
    if (result.capacityRequired > 0)
      this.logger.warn({
        event: 'inbound_putaway_capacity_required',
        count: result.capacityRequired,
        jobId: job.id,
      });
    return result;
  }
}

@Module({
  imports: [DbModule, BullModule.registerQueue({ name: PUTAWAY_QUEUE })],
  providers: [
    InventoryClock,
    PutawayPlanningService,
    PutawayPlanningSchedule,
    PutawayPlanningProcessor,
  ],
})
export class InboundPutawayWorkerModule {}
