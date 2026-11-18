import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService, type OrcaPlatformRlsContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';
import {
  DeploymentEnvironment,
  RateCollectionSource,
  RateCollectionStatus,
  RateCollectionTrigger,
} from '@prisma/client';

export const RATE_COLLECTION_QUEUE = 'q.platform.rate-collection';

function failure(
  category: 'VALIDATION' | 'CONFLICT' | 'NOT_FOUND',
  code: string,
  message: string,
) {
  return new ApplicationError({
    category,
    code: `RATE_INTELLIGENCE.${code}`,
    message,
  });
}

@Injectable()
export class RateCollectionQueueService {
  constructor(
    private readonly db: PrismaService,
    @InjectQueue(RATE_COLLECTION_QUEUE) private readonly queue: Queue,
  ) {}

  async enqueueManual(
    context: OrcaPlatformRlsContext,
    carrierAccountId: string,
    idempotencyKey: string,
  ) {
    if (!/^[0-9a-f-]{36}$/i.test(carrierAccountId))
      throw failure(
        'VALIDATION',
        'INVALID_CARRIER_ACCOUNT',
        'A carrier account is required.',
      );
    if (!/^[A-Za-z0-9._:-]{8,100}$/.test(idempotencyKey))
      throw failure(
        'VALIDATION',
        'IDEMPOTENCY_KEY_REQUIRED',
        'A valid Idempotency-Key is required.',
      );
    if (!context.platformUserId)
      throw failure(
        'VALIDATION',
        'PLATFORM_ACTOR_REQUIRED',
        'A platform actor is required.',
      );

    const account = await this.db.withOrcaContext(
      { ...context, action: 'carrier.read' },
      (tx) =>
        tx.carrierAccount.findFirst({
          where: {
            id: carrierAccountId,
            environment: DeploymentEnvironment.SANDBOX,
            status: 'CONNECTED',
          },
          select: { id: true, carrierId: true, warehouseId: true },
        }),
    );
    if (!account)
      throw failure(
        'NOT_FOUND',
        'CONNECTED_SANDBOX_ACCOUNT_REQUIRED',
        'Choose a connected sandbox carrier account.',
      );
    const scenarios = await this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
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
    if (scenarios.length > 500)
      throw failure(
        'VALIDATION',
        'SCENARIO_SET_INVALID',
        'A carrier can have at most 500 active sample routes.',
      );
    const contentHash = createHash('sha256')
      .update(
        `${account.id}|${scenarios.map((scenario) => scenario.id).join('|')}`,
      )
      .digest('hex');
    const actorId = context.platformUserId;

    const job = await this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.create' },
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'rate-collection:' + actorId + ':' + idempotencyKey},0))`;
        const prior = await tx.rateCollectionJob.findFirst({
          where: { createdByPlatformUserId: actorId, idempotencyKey },
          select: {
            id: true,
            contentHash: true,
            status: true,
            recordCount: true,
            startedAt: true,
          },
        });
        if (prior) {
          if (prior.contentHash !== contentHash)
            throw failure(
              'CONFLICT',
              'IDEMPOTENCY_CONFLICT',
              'This idempotency key was already used for a different collection.',
            );
          return { ...prior, replayed: true };
        }
        const created = await tx.rateCollectionJob.create({
          data: {
            id: randomUUID(),
            carrierId: account.carrierId,
            carrierAccountId: account.id,
            source: RateCollectionSource.SANDBOX_API,
            environment: DeploymentEnvironment.SANDBOX,
            status: RateCollectionStatus.PENDING,
            recordCount: 0,
            triggeredBy: RateCollectionTrigger.MANUAL,
            isSample: true,
            createdByPlatformUserId: actorId,
            idempotencyKey,
            contentHash,
          },
          select: {
            id: true,
            contentHash: true,
            status: true,
            recordCount: true,
            startedAt: true,
          },
        });
        return { ...created, replayed: false };
      },
    );
    const queued =
      job.status === RateCollectionStatus.PENDING ||
      job.status === RateCollectionStatus.RUNNING;
    if (queued) {
      const queueJobId = `rate-${job.id}`;
      const existing = await this.queue.getJob(queueJobId);
      if (!existing) {
        await this.queue.add(
          'collect',
          { collectionJobId: job.id },
          {
            jobId: queueJobId,
            attempts: 3,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: 200,
            removeOnFail: 500,
          },
        );
      } else if ((await existing.getState()) === 'failed') {
        await existing.retry();
      }
    }
    return {
      id: job.id,
      status: job.status,
      recordCount: job.recordCount,
      startedAt: job.startedAt,
      queued,
      replayed: job.replayed,
    };
  }
}

export function collectionContentHash(
  accountId: string,
  scenarioIds: readonly string[],
): string {
  return createHash('sha256')
    .update(`${accountId}|${[...scenarioIds].sort().join('|')}`)
    .digest('hex');
}
