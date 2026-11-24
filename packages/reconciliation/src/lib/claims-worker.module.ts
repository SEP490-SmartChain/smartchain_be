import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Module,
  Optional,
  type DynamicModule,
  type OnModuleInit,
  type Type,
} from '@nestjs/common';
import { Queue, UnrecoverableError, type Job } from 'bullmq';

import { DbModule, PrismaService } from '@orca/db';
import { LedgerCreditPort, RealtimeEventBusPort } from '@orca/shared';

export const CLAIM_CREDIT_QUEUE = 'q.reconciliation.claim-credit';
@Injectable()
export class ClaimCreditService {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerCreditPort,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  async sweep(): Promise<{ leased: number; completed: number }> {
    const rows = await this.db.withSystemJobContext(
      'claim_credit_sweep',
      'finance.read',
      (tx) =>
        tx.$queryRaw<
          { tenant_id: string; claim_id: string }[]
        >`SELECT * FROM public.orca_claim_credit_lease()`,
    );
    let completed = 0;
    for (const row of rows) {
      let succeeded = false;
      try {
        await this.ledger.credit({
          tenantId: row.tenant_id,
          sourceType: 'APPROVED_CLAIM',
          sourceId: row.claim_id,
        });
        succeeded = true;
      } catch {
        // Keep the durable intent retryable. Never persist provider errors/credentials.
        succeeded = false;
      }
      await this.db.withSystemJobContext(
        'claim_credit_sweep',
        'finance.update',
        (tx) =>
          tx.$executeRaw`SELECT public.orca_claim_credit_finish(${row.tenant_id}::uuid,${row.claim_id}::uuid,${succeeded})`,
        { tenantId: row.tenant_id, jobId: row.claim_id },
      );
      if (succeeded) {
        completed++;
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `claim-credit:${row.claim_id}`,
            topic: 'claim.credit_posted',
            tenantId: row.tenant_id,
            payload: {
              claimId: row.claim_id,
              tenantId: row.tenant_id,
            },
          })
          .catch(() => undefined);
      }
    }
    return { leased: rows.length, completed };
  }
}
@Injectable()
export class ClaimCreditSchedule implements OnModuleInit {
  constructor(@InjectQueue(CLAIM_CREDIT_QUEUE) private readonly queue: Queue) {}
  async onModuleInit(): Promise<void> {
    const opts = {
      attempts: 5,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    };
    await this.queue.upsertJobScheduler(
      'claim-credit-minute',
      { every: 60000 },
      { name: 'sweep', data: {}, opts },
    );
    await this.queue.add('sweep', {}, opts);
  }
}
@Processor(CLAIM_CREDIT_QUEUE, { concurrency: 1 })
export class ClaimCreditProcessor extends WorkerHost {
  constructor(private readonly credit: ClaimCreditService) {
    super();
  }
  override async process(
    job: Pick<Job<unknown>, 'name' | 'data'>,
  ): Promise<unknown> {
    if (
      job.name !== 'sweep' ||
      typeof job.data !== 'object' ||
      job.data === null ||
      Array.isArray(job.data) ||
      Object.keys(job.data).length !== 0
    )
      throw new UnrecoverableError('CLAIM.CREDIT_JOB_INVALID');
    return this.credit.sweep();
  }
}
@Module({})
export class ClaimsWorkerModule {
  static register(ledgerModule: Type<unknown>): DynamicModule {
    return {
      module: ClaimsWorkerModule,
      imports: [
        DbModule,
        ledgerModule,
        BullModule.registerQueue({ name: CLAIM_CREDIT_QUEUE }),
      ],
      providers: [
        ClaimCreditService,
        ClaimCreditSchedule,
        ClaimCreditProcessor,
      ],
      exports: [ClaimCreditService],
    };
  }
}
