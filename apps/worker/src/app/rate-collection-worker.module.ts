import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  Module,
  Optional,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RealtimeEventBusPort } from '@orca/shared';
import {
  DeploymentEnvironment,
  Prisma,
  RateCollectionSource,
  RateCollectionStatus,
  RateCollectionTrigger,
} from '@prisma/client';
import { Queue, type Job } from 'bullmq';
import { randomUUID } from 'node:crypto';

import { CatalogModule, CarrierRateQuoteService } from '@orca/catalog';
import { DbModule, PrismaService } from '@orca/db';
import {
  collectionContentHash,
  RATE_COLLECTION_QUEUE,
  RateChangeDetectionService,
  RateSamplePlannerService,
} from '@orca/platform';

interface RateCollectionJobData {
  collectionJobId: string;
}
const RATE_COLLECTION_CONCURRENCY = 5;
const RATE_COLLECTION_CIRCUIT_THRESHOLD = 3;
type QueueJob = Pick<
  Job<RateCollectionJobData>,
  'name' | 'data' | 'attemptsMade' | 'opts'
>;

function validJobId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function sanitizedErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'RATE_COLLECTION.PROVIDER_ERROR';
  const match = /^RATE_QUOTE\.([A-Z0-9_]+)$/.exec(error.message);
  return match
    ? `RATE_COLLECTION.${match[1]}`
    : 'RATE_COLLECTION.PROVIDER_ERROR';
}

/** Collection outcomes the seller can act on keep their own code instead of WORKER_FAILED. */
const REPORTED_JOB_ERROR_CODES: ReadonlySet<string> = new Set([
  'RATE_COLLECTION.NO_SAMPLE_POINTS',
  'RATE_COLLECTION.SCENARIO_SET_INVALID',
]);

function failedJobErrorCode(error: unknown): string {
  return error instanceof Error && REPORTED_JOB_ERROR_CODES.has(error.message)
    ? error.message
    : 'RATE_COLLECTION.WORKER_FAILED';
}

/** Reserves a single daily job under the worker's separate read and create actions. */
export function reserveScheduledCollection(
  db: PrismaService,
  account: { id: string; carrierId: string },
  idempotencyKey: string,
  contentHash: string,
): Promise<{ id: string; status: RateCollectionStatus }> {
  return db.withSystemJobContext(
    'rate_collection',
    'carrier_purchase.read',
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${idempotencyKey}, 0))`;
      const existing = await tx.rateCollectionJob.findFirst({
        where: {
          carrierAccountId: account.id,
          triggeredBy: RateCollectionTrigger.SCHEDULE,
          idempotencyKey,
        },
        select: { id: true, status: true },
      });
      if (existing) return existing;
      await PrismaService.applyOrcaContext(tx, {
        actorScope: 'SYSTEM',
        systemJob: 'rate_collection',
        action: 'carrier_purchase.create',
      });
      const id = randomUUID();
      // The create action may insert, but RLS forbids reading the inserted row via RETURNING.
      const inserted = await tx.rateCollectionJob.createMany({
        data: {
          id,
          carrierId: account.carrierId,
          carrierAccountId: account.id,
          source: RateCollectionSource.SANDBOX_API,
          environment: DeploymentEnvironment.SANDBOX,
          status: RateCollectionStatus.PENDING,
          recordCount: 0,
          triggeredBy: RateCollectionTrigger.SCHEDULE,
          isSample: true,
          idempotencyKey,
          contentHash,
        },
      });
      if (inserted.count !== 1)
        throw new Error('RATE_COLLECTION.SCHEDULE_INSERT_FAILED');
      return { id, status: RateCollectionStatus.PENDING };
    },
  );
}

@Injectable()
export class RateCollectionSchedule implements OnModuleInit {
  constructor(
    @InjectQueue(RATE_COLLECTION_QUEUE) private readonly queue: Queue,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    const pattern =
      this.config.get<string>('RATE_COLLECTION_CRON')?.trim() || '0 6 * * *';
    await this.queue.upsertJobScheduler(
      'rate-collection-daily',
      { pattern, tz: 'Asia/Ho_Chi_Minh' },
      {
        name: 'scheduled-sweep',
        data: {},
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: 50,
          removeOnFail: 50,
        },
      },
    );
  }
}

@Processor(RATE_COLLECTION_QUEUE, { concurrency: 2, lockDuration: 60_000 })
export class RateCollectionProcessor extends WorkerHost {
  private readonly logger = new Logger(RateCollectionProcessor.name);
  constructor(
    private readonly db: PrismaService,
    private readonly quotes: CarrierRateQuoteService,
    private readonly planner: RateSamplePlannerService,
    private readonly detection: RateChangeDetectionService,
    @InjectQueue(RATE_COLLECTION_QUEUE) private readonly queue: Queue,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {
    super();
  }

  override async process(job: QueueJob): Promise<unknown> {
    if (job.name === 'scheduled-sweep') return this.scheduleConnectedAccounts();
    if (job.name !== 'collect' || !validJobId(job.data?.collectionJobId))
      throw new Error('RATE_COLLECTION.INVALID_QUEUE_JOB');
    return this.collect(job.data.collectionJobId, job);
  }

  private async scheduleConnectedAccounts(): Promise<{ queued: number }> {
    await this.planner.ensureGenerated();
    const accounts = await this.db.withSystemJobContext(
      'rate_collection',
      'carrier.read',
      (tx) =>
        tx.carrierAccount.findMany({
          where: {
            environment: DeploymentEnvironment.SANDBOX,
            status: 'CONNECTED',
            orcaCarrier: {
              code: { in: ['GHN', 'GHTK'] },
              isActive: true,
              deletedAt: null,
            },
          },
          select: { id: true, carrierId: true, warehouseId: true },
          orderBy: [{ carrierId: 'asc' }, { id: 'asc' }],
          take: 200,
        }),
    );
    const localDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    let queued = 0;
    for (const account of accounts) {
      const scenarioIds = await this.db.withSystemJobContext(
        'rate_collection',
        'carrier_purchase.read',
        (tx) =>
          tx.rateCollectionScenario.findMany({
            where: {
              carrierId: account.carrierId,
              originWarehouseId: account.warehouseId,
              isActive: true,
            },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: 501,
          }),
      );
      if (!scenarioIds.length || scenarioIds.length > 500) continue;
      const idempotencyKey = `schedule:${account.id}:${localDate}`;
      const contentHash = collectionContentHash(
        account.id,
        scenarioIds.map((row) => row.id),
      );
      const collection = await reserveScheduledCollection(
        this.db,
        account,
        idempotencyKey,
        contentHash,
      );
      if (
        collection.status === RateCollectionStatus.PENDING ||
        collection.status === RateCollectionStatus.RUNNING
      ) {
        await this.queue.add(
          'collect',
          { collectionJobId: collection.id },
          {
            jobId: `rate-${collection.id}`,
            attempts: 3,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: 200,
            removeOnFail: 500,
          },
        );
        queued += 1;
      }
    }
    return { queued };
  }

  private async collect(
    collectionJobId: string,
    queueJob: QueueJob,
  ): Promise<unknown> {
    const scope = 'rate_collection';
    const job = await this.db.withSystemJobContext(
      scope,
      'carrier_purchase.read',
      (tx) =>
        tx.rateCollectionJob.findFirst({
          where: { id: collectionJobId },
          select: {
            id: true,
            carrierId: true,
            carrierAccountId: true,
            source: true,
            environment: true,
            status: true,
          },
        }),
    );
    // RLS shows carrier_accounts only to `carrier.read`; a nested select under
    // `carrier_purchase.read` silently returns null, so the account is read on its own.
    const carrierAccountId = job?.carrierAccountId;
    const carrierAccount = carrierAccountId
      ? await this.db.withSystemJobContext(scope, 'carrier.read', (tx) =>
          tx.carrierAccount.findFirst({
            where: { id: carrierAccountId, carrierId: job.carrierId },
            select: { warehouseId: true, environment: true, status: true },
          }),
        )
      : null;
    if (
      !job ||
      job.source !== RateCollectionSource.SANDBOX_API ||
      !carrierAccountId ||
      !carrierAccount ||
      job.environment !== DeploymentEnvironment.SANDBOX ||
      carrierAccount.environment !== DeploymentEnvironment.SANDBOX ||
      carrierAccount.status !== 'CONNECTED'
    )
      throw new Error('RATE_COLLECTION.JOB_INVALID');
    if (
      job.status === RateCollectionStatus.SUCCEEDED ||
      job.status === RateCollectionStatus.PARTIAL ||
      job.status === RateCollectionStatus.FAILED
    )
      return { status: job.status, replayed: true };
    if (job.status === RateCollectionStatus.PENDING) {
      await this.db.withSystemJobContext(
        scope,
        'carrier_purchase.update',
        (tx) =>
          tx.rateCollectionJob.update({
            where: { id: job.id },
            data: {
              status: RateCollectionStatus.RUNNING,
              startedAt: new Date(),
            },
          }),
      );
    }
    const originWarehouseId = carrierAccount.warehouseId;
    try {
      await this.planner.ensureGenerated();
      const scenarios = await this.db.withSystemJobContext(
        scope,
        'carrier_purchase.read',
        (tx) =>
          tx.rateCollectionScenario.findMany({
            where: {
              carrierId: job.carrierId,
              originWarehouseId,
              isActive: true,
            },
            select: {
              id: true,
              serviceId: true,
              originDivisionCode: true,
              destinationDivisionCode: true,
              weightG: true,
              lengthCm: true,
              widthCm: true,
              heightCm: true,
              declaredValueVnd: true,
              codValueVnd: true,
              isSample: true,
            },
            orderBy: { id: 'asc' },
            take: 501,
          }),
      );
      if (!scenarios.length)
        throw new Error('RATE_COLLECTION.NO_SAMPLE_POINTS');
      if (scenarios.length > 500)
        throw new Error('RATE_COLLECTION.SCENARIO_SET_INVALID');

      const observations =
        new Array<Prisma.RateQuoteObservationCreateManyInput>(scenarios.length);
      let nextIndex = 0;
      let consecutiveFailures = 0;
      let circuitOpen = false;
      const workerCount = Math.min(
        RATE_COLLECTION_CONCURRENCY,
        scenarios.length,
      );
      const runWorker = async (): Promise<void> => {
        while (true) {
          const index = nextIndex;
          if (index >= scenarios.length) return;
          nextIndex += 1;
          const scenario = scenarios[index];
          if (!scenario) return;
          if (circuitOpen) {
            observations[index] = {
              collectionJobId,
              scenarioId: scenario.id,
              carrierId: job.carrierId,
              serviceId: scenario.serviceId,
              quotedPriceVnd: null,
              deliveryDays: null,
              feeBreakdown: {},
              isDeliverable: false,
              errorCode: 'RATE_COLLECTION.CIRCUIT_OPEN',
              isSample: scenario.isSample,
            };
            continue;
          }
          try {
            const result = await this.quotes.quote(
              {
                actorScope: 'SYSTEM',
                systemJob: scope,
                jobId: collectionJobId,
                action: 'carrier.read',
              },
              carrierAccountId,
              {
                serviceId: scenario.serviceId,
                originDivisionCode: scenario.originDivisionCode,
                destinationDivisionCode: scenario.destinationDivisionCode,
                weightG: scenario.weightG,
                lengthCm: scenario.lengthCm,
                widthCm: scenario.widthCm,
                heightCm: scenario.heightCm,
                declaredValueVnd: Number(scenario.declaredValueVnd),
                codValueVnd: Number(scenario.codValueVnd),
              },
            );
            if (!circuitOpen) consecutiveFailures = 0;
            observations[index] = {
              collectionJobId,
              scenarioId: scenario.id,
              carrierId: job.carrierId,
              serviceId: scenario.serviceId,
              quotedPriceVnd: result.quotedPriceVnd,
              deliveryDays: result.deliveryDays,
              feeBreakdown: result.feeBreakdown,
              isDeliverable: result.isDeliverable,
              errorCode: null,
              isSample: scenario.isSample,
            };
          } catch (error) {
            consecutiveFailures += 1;
            if (consecutiveFailures >= RATE_COLLECTION_CIRCUIT_THRESHOLD) {
              circuitOpen = true;
            }
            const errorCode = sanitizedErrorCode(error);
            if (errorCode === 'RATE_COLLECTION.PROVIDER_ERROR')
              this.logger.warn(
                `Quote call failed: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`,
              );
            observations[index] = {
              collectionJobId,
              scenarioId: scenario.id,
              carrierId: job.carrierId,
              serviceId: scenario.serviceId,
              quotedPriceVnd: null,
              deliveryDays: null,
              feeBreakdown: {},
              isDeliverable: false,
              errorCode,
              isSample: scenario.isSample,
            };
          }
        }
      };
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
      await this.db.withSystemJobContext(
        scope,
        'carrier_purchase.create',
        async (tx) => {
          await tx.rateQuoteObservation.createMany({
            data: observations,
            skipDuplicates: true,
          });
        },
      );
      const successes = observations.filter(
        (row) => row.errorCode === null,
      ).length;
      // Answers without a single usable price are not a successful collection.
      const hasPrice = observations.some(
        (row) =>
          row.quotedPriceVnd !== null && row.quotedPriceVnd !== undefined,
      );
      const status = !hasPrice
        ? RateCollectionStatus.FAILED
        : successes === observations.length
          ? RateCollectionStatus.SUCCEEDED
          : RateCollectionStatus.PARTIAL;
      await this.db.withSystemJobContext(
        scope,
        'carrier_purchase.update',
        (tx) =>
          tx.rateCollectionJob.update({
            where: { id: collectionJobId },
            data: {
              status,
              recordCount: observations.length,
              finishedAt: new Date(),
              errorCode:
                observations.find((row) => row.errorCode !== null)?.errorCode ??
                (hasPrice ? null : 'RATE_COLLECTION.NO_DELIVERABLE_QUOTES'),
            },
          }),
      );
      // Alerting must never turn a stored collection into a failed job.
      if (status !== RateCollectionStatus.FAILED)
        await this.detection
          .detect(collectionJobId)
          .catch((error: unknown) =>
            this.logger.warn(
              `Rate change detection failed: ${error instanceof Error ? error.message : 'unknown'}`,
            ),
          );
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `rate-collection:${collectionJobId}:${status}`,
          topic: 'rate.collection_completed',
          warehouseId: originWarehouseId,
          payload: {
            collectionJobId,
            carrierId: job.carrierId,
            warehouseId: originWarehouseId,
            status,
            recordCount: observations.length,
          },
        })
        .catch(() => undefined);
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
      return { status, recordCount: observations.length };
    } catch (error) {
      const maxAttempts =
        typeof queueJob.opts.attempts === 'number' ? queueJob.opts.attempts : 1;
      if (queueJob.attemptsMade + 1 >= maxAttempts) {
        await this.db
          .withSystemJobContext(scope, 'carrier_purchase.update', (tx) =>
            tx.rateCollectionJob.updateMany({
              where: {
                id: collectionJobId,
                status: RateCollectionStatus.RUNNING,
              },
              data: {
                status: RateCollectionStatus.FAILED,
                finishedAt: new Date(),
                errorCode: failedJobErrorCode(error),
              },
            }),
          )
          .catch(() => undefined);
      }
      throw error;
    }
  }
}

@Module({
  imports: [
    DbModule,
    CatalogModule,
    BullModule.registerQueue({ name: RATE_COLLECTION_QUEUE }),
  ],
  providers: [
    RateSamplePlannerService,
    RateChangeDetectionService,
    RateCollectionSchedule,
    RateCollectionProcessor,
  ],
})
export class RateIntelligenceWorkerModule {}
