import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { Queue, UnrecoverableError, type Job } from 'bullmq';

import { DbModule } from '@orca/db';
import { LedgerCreditPort } from '@orca/shared';

import {
  BillingCycleWorkerModule,
  BillingSellerDiscovery,
} from './billing-cycle-worker.module';
import { BillingClock } from './services/billing-clock';
import { LedgerFacade } from './services/ledger-facade.service';
import { WeeklyPayoutService } from './services/weekly-payout.service';

export const WEEKLY_PAYOUT_QUEUE = 'q.billing.payout';
export const PAYOUT_REVIEW_QUEUE = 'q.billing.payout-review';
type PayoutJob = Pick<Job<{ tenantId?: unknown }>, 'name' | 'data'>;
function seller(job: PayoutJob): string {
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

@Injectable()
export class PayoutSchedule implements OnModuleInit {
  constructor(
    @InjectQueue(WEEKLY_PAYOUT_QUEUE) private readonly weekly: Queue,
    @InjectQueue(PAYOUT_REVIEW_QUEUE) private readonly review: Queue,
  ) {}
  async onModuleInit(): Promise<void> {
    for (const [queue, key, pattern] of [
      [this.weekly, 'payout-monday', '0 6 * * 1'],
      [this.review, 'payout-tuesday-deadline', '0 0 * * 3'],
    ] as const) {
      const opts = {
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 100,
        removeOnFail: 100,
      };
      await queue.upsertJobScheduler(
        key,
        { pattern, tz: 'Asia/Ho_Chi_Minh' },
        { name: 'sweep', data: {}, opts },
      );
      // Safe startup recovery: immutable seller/week keys and deadlines govern
      // generation; this never approves a statement or transfers money.
      await queue.add('sweep', {}, opts);
    }
  }
}

@Processor(WEEKLY_PAYOUT_QUEUE, { concurrency: 1 })
export class WeeklyPayoutProcessor extends WorkerHost {
  constructor(
    @InjectQueue(WEEKLY_PAYOUT_QUEUE) private readonly queue: Queue,
    private readonly discovery: BillingSellerDiscovery,
    private readonly payout: WeeklyPayoutService,
  ) {
    super();
  }
  override async process(job: PayoutJob): Promise<unknown> {
    if (job.name === 'sweep')
      return { queued: await this.discovery.enqueue(this.queue) };
    return this.payout.generate(seller(job));
  }
}

@Processor(PAYOUT_REVIEW_QUEUE, { concurrency: 1 })
export class PayoutReviewProcessor extends WorkerHost {
  constructor(
    @InjectQueue(PAYOUT_REVIEW_QUEUE) private readonly queue: Queue,
    private readonly discovery: BillingSellerDiscovery,
    private readonly payout: WeeklyPayoutService,
  ) {
    super();
  }
  override async process(job: PayoutJob): Promise<unknown> {
    if (job.name === 'sweep')
      return { queued: await this.discovery.enqueue(this.queue) };
    return this.payout.review(seller(job));
  }
}

@Module({
  imports: [
    DbModule,
    BillingCycleWorkerModule,
    BullModule.registerQueue(
      { name: WEEKLY_PAYOUT_QUEUE },
      { name: PAYOUT_REVIEW_QUEUE },
    ),
  ],
  providers: [
    BillingClock,
    WeeklyPayoutService,
    LedgerFacade,
    { provide: LedgerCreditPort, useExisting: LedgerFacade },
    PayoutSchedule,
    WeeklyPayoutProcessor,
    PayoutReviewProcessor,
  ],
  exports: [LedgerCreditPort, LedgerFacade],
})
export class PayoutWorkerModule {}
