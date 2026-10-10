import { InjectQueue, BullModule, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { Queue, type Job, UnrecoverableError } from 'bullmq';

import { DbModule } from '@smartchain/db';

import { InventoryClock } from './adapters/inventory-clock';
import { InventoryModule } from './inventory.module';
import {
  ReservationSweepService,
  RESERVATION_SWEEP_QUEUE,
} from './services/reservation-sweep.service';

@Injectable()
class ReservationSweepSchedule implements OnModuleInit {
  constructor(
    @InjectQueue(RESERVATION_SWEEP_QUEUE) private readonly queue: Queue,
  ) {}
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'reservation-sweep-minute',
      { every: 60_000 },
      {
        name: 'sweep',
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

@Processor(RESERVATION_SWEEP_QUEUE, { concurrency: 1 })
export class ReservationSweepProcessor extends WorkerHost {
  constructor(private readonly sweeper: ReservationSweepService) {
    super();
  }
  override async process(job: Job): Promise<number> {
    if (job.name !== 'sweep')
      throw new UnrecoverableError('Unknown reservation sweep job');
    return this.sweeper.sweep();
  }
}

@Module({
  imports: [
    DbModule,
    InventoryModule,
    BullModule.registerQueue({ name: RESERVATION_SWEEP_QUEUE }),
  ],
  providers: [
    InventoryClock,
    ReservationSweepService,
    ReservationSweepSchedule,
    ReservationSweepProcessor,
  ],
})
export class InventoryWorkerModule {}
