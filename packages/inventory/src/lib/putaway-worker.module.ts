import { InjectQueue, BullModule, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnModuleInit } from '@nestjs/common';
import { Queue, type Job, UnrecoverableError } from 'bullmq';

import { DbModule } from '@smartchain/db';

import { InventoryClock } from './adapters/inventory-clock';
import {
  PutawayPlanningService,
  PUTAWAY_QUEUE,
} from './services/putaway-planning.service';

@Injectable()
export class PutawayPlanningSchedule implements OnModuleInit {
  constructor(@InjectQueue(PUTAWAY_QUEUE) private readonly queue: Queue) {}
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'inbound-putaway-minute',
      { every: 60_000 },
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
  ): Promise<{ planned: number; capacityRequired: number }> {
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
