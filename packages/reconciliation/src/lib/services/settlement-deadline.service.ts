import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { Queue, UnrecoverableError, type Job } from 'bullmq';

import { PrismaService } from '@orca/db';

export const RECON_DEADLINE_QUEUE = 'q.reconciliation.deadline';

@Injectable()
export class SettlementDeadlineSchedule implements OnModuleInit {
  constructor(
    @InjectQueue(RECON_DEADLINE_QUEUE) private readonly queue: Queue,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'reconciliation-sunday-deadline',
      { pattern: '0 18 * * 0', tz: 'Asia/Ho_Chi_Minh' },
      {
        name: 'due',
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

@Processor(RECON_DEADLINE_QUEUE, { concurrency: 1 })
export class SettlementDeadlineProcessor extends WorkerHost {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override async process(job: Pick<Job, 'name'>): Promise<unknown> {
    if (job.name !== 'due')
      throw new UnrecoverableError('RECONCILIATION.INVALID_DEADLINE_JOB');
    return this.db.withSystemJobContext(
      'reconciliation_ingest',
      'reconciliation.update',
      (tx) => tx.$queryRaw`SELECT orca_recon_notify_due() AS notified`,
      { jobId: 'sunday-deadline' },
    );
  }
}
