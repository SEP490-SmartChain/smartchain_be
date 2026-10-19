import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { Queue, type Job, UnrecoverableError } from 'bullmq';
import { LowStockScanService } from './services/low-stock-scan.service';
import { InventoryModule } from './inventory.module';
import {
  EXPIRY_SCAN_QUEUE,
  ExpiryScanService,
} from './services/expiry-scan.service';
@Injectable()
export class ExpiryScanSchedule implements OnModuleInit {
  constructor(@InjectQueue(EXPIRY_SCAN_QUEUE) private readonly queue: Queue) {}
  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'expiry-business-day',
      { pattern: '10 0 * * *', tz: 'Asia/Ho_Chi_Minh' },
      {
        name: 'scan',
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
@Processor(EXPIRY_SCAN_QUEUE, { concurrency: 1 })
export class ExpiryScanProcessor extends WorkerHost {
  constructor(
    private readonly scanner: ExpiryScanService,
    private readonly lowStock: LowStockScanService,
  ) {
    super();
  }
  override async process(
    job: Job,
  ): Promise<{ scanned: number; alerts: number }> {
    if (job.name !== 'scan')
      throw new UnrecoverableError('INVENTORY.INVALID_EXPIRY_JOB');
    const expiry = await this.scanner.sweep();
    const stock = await this.lowStock.sweep();
    return {
      scanned: expiry.scanned + stock.scanned,
      alerts: expiry.alerts + stock.alerts,
    };
  }
}
@Module({
  imports: [
    InventoryModule,
    BullModule.registerQueue({ name: EXPIRY_SCAN_QUEUE }),
  ],
  providers: [ExpiryScanSchedule, ExpiryScanProcessor],
})
export class ExpiryWorkerModule {}
