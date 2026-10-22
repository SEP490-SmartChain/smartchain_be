import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { Queue, type Job, UnrecoverableError } from 'bullmq';

import { DbModule, PrismaService } from '@orca/db';

import { BillingClock } from './services/billing-clock';
import { DailyStorageService } from './services/daily-storage.service';
import { MonthlyInvoiceService } from './services/monthly-invoice.service';

export const DAILY_BILLING_QUEUE = 'q.billing.daily';
export const INVOICE_BILLING_QUEUE = 'q.billing.invoice';

@Injectable()
export class BillingCycleSchedule implements OnModuleInit {
  constructor(
    @InjectQueue(DAILY_BILLING_QUEUE) private readonly daily: Queue,
    @InjectQueue(INVOICE_BILLING_QUEUE) private readonly monthly: Queue,
  ) {}
  async onModuleInit(): Promise<void> {
    for (const [queue, key, pattern] of [
      [this.daily, 'storage-business-day', '0 0 * * *'],
      [this.monthly, 'invoice-business-day', '15 0 * * *'],
    ] as const)
      await queue.upsertJobScheduler(
        key,
        { pattern, tz: 'Asia/Ho_Chi_Minh' },
        {
          name: 'sweep',
          data: {},
          opts: {
            attempts: 5,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: 100,
            removeOnFail: 100,
          },
        },
      );
  }
}

@Injectable()
export class BillingSellerDiscovery {
  constructor(private readonly db: PrismaService) {}
  async enqueue(queue: Pick<Queue, 'addBulk'>): Promise<number> {
    let after: string | null = null,
      count = 0;
    for (;;) {
      const rows: { id: string }[] = await this.db.withSystemJobContext(
        'billing_schedule',
        'finance.read',
        (tx) =>
          tx.$queryRaw`SELECT * FROM orca_billing_sellers(${after}::uuid)`,
      );
      if (!rows.length) return count;
      await queue.addBulk(
        rows.map((row) => ({
          name: 'seller',
          data: { tenantId: row.id },
          opts: {
            attempts: 5,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: 500,
            removeOnFail: 500,
          },
        })),
      );
      count += rows.length;
      after = rows.at(-1)?.id ?? null;
      if (!after) return count;
    }
  }
}

type BillingJob = Pick<Job<{ tenantId?: unknown }>, 'name' | 'data'>;

function seller(job: BillingJob): string {
  if (
    job.name !== 'seller' ||
    typeof job.data?.tenantId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      job.data.tenantId,
    )
  )
    throw new UnrecoverableError('COMMERCIAL.BILLING_JOB_INVALID');
  return job.data.tenantId;
}

@Processor(DAILY_BILLING_QUEUE, { concurrency: 1 })
export class DailyBillingProcessor extends WorkerHost {
  constructor(
    @InjectQueue(DAILY_BILLING_QUEUE) private readonly queue: Queue,
    private readonly discovery: BillingSellerDiscovery,
    private readonly storage: DailyStorageService,
  ) {
    super();
  }
  override async process(job: BillingJob): Promise<unknown> {
    if (job.name === 'sweep')
      return { queued: await this.discovery.enqueue(this.queue) };
    return this.storage.capture(seller(job));
  }
}

@Processor(INVOICE_BILLING_QUEUE, { concurrency: 1 })
export class InvoiceBillingProcessor extends WorkerHost {
  constructor(
    @InjectQueue(INVOICE_BILLING_QUEUE) private readonly queue: Queue,
    private readonly discovery: BillingSellerDiscovery,
    private readonly monthly: MonthlyInvoiceService,
  ) {
    super();
  }
  override async process(job: BillingJob): Promise<unknown> {
    if (job.name === 'sweep')
      return { queued: await this.discovery.enqueue(this.queue) };
    // UC-122 is scheduled; UC-123 requires an explicit Accountant decision.
    return { subscription: await this.monthly.subscribe(seller(job)) };
  }
}

@Module({
  imports: [
    DbModule,
    BullModule.registerQueue(
      { name: DAILY_BILLING_QUEUE },
      { name: INVOICE_BILLING_QUEUE },
    ),
  ],
  providers: [
    BillingClock,
    DailyStorageService,
    MonthlyInvoiceService,
    BillingSellerDiscovery,
    BillingCycleSchedule,
    DailyBillingProcessor,
    InvoiceBillingProcessor,
  ],
  exports: [BillingSellerDiscovery],
})
export class BillingCycleWorkerModule {}
