import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Queue } from 'bullmq';

import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { ApplicationError, RealtimeEventBusPort } from '@orca/shared';

import { InventoryClock } from '../adapters/inventory-clock';
import {
  DEMAND_FORECAST_DAILY_LIMIT,
  DEMAND_FORECAST_JOB,
  DEMAND_FORECAST_MAX_ATTEMPTS,
  DEMAND_FORECAST_QUEUE,
} from '../demand-forecast.constants';
import { businessDate } from '../domain/expiry-level';
import type { DemandForecastRegion } from '../domain/replenishment-province-regions';
import type {
  DemandForecastJobInput,
  DemandForecastJobResult,
} from './demand-forecast.service';

export type ForecastRunStatus =
  | 'QUEUED'
  | 'RUNNING'
  | DemandForecastJobResult['status']
  | 'FAILED';
export interface ForecastRun {
  readonly jobId: string;
  readonly productId: string;
  readonly region: DemandForecastRegion;
  readonly status: ForecastRunStatus;
  readonly attempts: number;
  readonly forecastStartDate: string;
  readonly createdAt: Date;
  readonly result: DemandForecastJobResult | null;
}
export interface CreateForecastRunInput {
  readonly tenantId: string;
  readonly productId: string;
  readonly region: DemandForecastRegion;
}

type Transaction = Prisma.TransactionClient;

/**
 * A RUNNING row older than this has lost its worker (provider timeout is at most 30 s).
 * Reads report it as FAILED without writing, and only an explicit retry re-queues it.
 */
const ABANDONED_AFTER = Prisma.sql`interval '10 minutes'`;
const PROJECTION = Prisma.sql`id AS "jobId", product_id AS "productId", region,
  CASE WHEN status='RUNNING' AND updated_at < now()-${ABANDONED_AFTER} THEN 'FAILED' ELSE status END AS status,
  attempts::int AS attempts, to_char(forecast_start_date,'YYYY-MM-DD') AS "forecastStartDate",
  created_at AS "createdAt", result`;
const RETRYABLE = Prisma.sql`(status IN ('FAILED','PROVIDER_UNAVAILABLE')
  OR (status='RUNNING' AND updated_at < now()-${ABANDONED_AFTER}))`;

function notFound(): ApplicationError {
  return new ApplicationError({
    category: 'NOT_FOUND',
    code: 'INVENTORY.FORECAST_NOT_FOUND',
    message: 'Forecast or product not found.',
    messageKey: 'common.notFound',
  });
}

/** Persistent run state (UC-164). Redis can be rebuilt without repeating a claimed model call. */
@Injectable()
export class DemandForecastRunsService {
  constructor(
    private readonly db: PrismaService,
    @InjectQueue(DEMAND_FORECAST_QUEUE)
    private readonly queue: Queue<DemandForecastJobInput>,
    private readonly clock: InventoryClock,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  /** Creates or reuses today's run; the server owns the Vietnam business-date cutoff. */
  async create(
    context: OrcaRlsContext,
    input: CreateForecastRunInput,
  ): Promise<ForecastRun> {
    const forecastStartDate = businessDate(this.clock.now());
    const run = await this.db.withOrcaContext(context, async (tx) => {
      await this.lockSeller(tx, input.tenantId);
      await this.requireActiveProduct(tx, input.tenantId, input.productId);
      const [existing] = await tx.$queryRaw<ForecastRun[]>(
        Prisma.sql`SELECT ${PROJECTION} FROM demand_forecast_runs WHERE tenant_id=${input.tenantId}::uuid AND product_id=${input.productId}::uuid AND region=${input.region} AND forecast_start_date=${forecastStartDate}::date`,
      );
      if (existing) return existing;
      const [count] = await tx.$queryRaw<
        { count: number }[]
      >`SELECT count(*)::int AS count FROM demand_forecast_runs WHERE tenant_id=${input.tenantId}::uuid AND forecast_start_date=${forecastStartDate}::date`;
      if ((count?.count ?? 0) >= DEMAND_FORECAST_DAILY_LIMIT)
        throw new ApplicationError({
          category: 'RATE_LIMIT',
          code: 'INVENTORY.FORECAST_DAILY_LIMIT',
          message: `Daily forecast limit reached (${DEMAND_FORECAST_DAILY_LIMIT} SKU/region combinations).`,
          messageKey: 'common.rateLimited',
          details: { limit: DEMAND_FORECAST_DAILY_LIMIT },
        });
      const [created] = await tx.$queryRaw<ForecastRun[]>(
        Prisma.sql`INSERT INTO demand_forecast_runs(id,tenant_id,product_id,region,forecast_start_date) VALUES (${randomUUID()}::uuid,${input.tenantId}::uuid,${input.productId}::uuid,${input.region},${forecastStartDate}::date) RETURNING ${PROJECTION}`,
      );
      if (!created) throw new Error('Forecast insert returned no row');
      return created;
    });
    await this.ensureQueued(run, input.tenantId);
    return run;
  }

  /** Re-queues a failed/abandoned run under a new job id; the old job can no longer finish it. */
  async retry(
    context: OrcaRlsContext,
    tenantId: string,
    id: string,
  ): Promise<ForecastRun> {
    const run = await this.db.withOrcaContext(context, async (tx) => {
      await this.lockSeller(tx, tenantId);
      const [current] = await tx.$queryRaw<ForecastRun[]>(
        Prisma.sql`SELECT ${PROJECTION} FROM demand_forecast_runs WHERE id=${id}::uuid AND tenant_id=${tenantId}::uuid`,
      );
      if (!current) throw notFound();
      await this.requireActiveProduct(tx, tenantId, current.productId);
      if (current.attempts >= DEMAND_FORECAST_MAX_ATTEMPTS)
        throw new ApplicationError({
          category: 'RATE_LIMIT',
          code: 'INVENTORY.FORECAST_RETRY_LIMIT',
          message: `Forecast retry limit reached (${DEMAND_FORECAST_MAX_ATTEMPTS} attempts per day).`,
          messageKey: 'common.rateLimited',
          details: { limit: DEMAND_FORECAST_MAX_ATTEMPTS },
        });
      const [requeued] = await tx.$queryRaw<ForecastRun[]>(
        Prisma.sql`UPDATE demand_forecast_runs SET id=${randomUUID()}::uuid,status='QUEUED',result=NULL,attempts=attempts+1,updated_at=now() WHERE id=${id}::uuid AND tenant_id=${tenantId}::uuid AND ${RETRYABLE} RETURNING ${PROJECTION}`,
      );
      if (!requeued)
        throw new ApplicationError({
          category: 'CONFLICT',
          code: 'INVENTORY.FORECAST_NOT_RETRYABLE',
          message:
            'Only a failed or provider-unavailable forecast can be retried.',
          messageKey: 'common.conflict',
          details: { status: current.status },
        });
      return requeued;
    });
    await this.ensureQueued(run, tenantId);
    return run;
  }

  /** Read-only in PostgreSQL; only repairs a lost Redis job for a QUEUED run. */
  async get(
    context: OrcaRlsContext,
    tenantId: string,
    id: string,
  ): Promise<ForecastRun> {
    const [run] = await this.db.withOrcaContext(context, (tx) =>
      tx.$queryRaw<ForecastRun[]>(
        Prisma.sql`SELECT ${PROJECTION} FROM demand_forecast_runs WHERE id=${id}::uuid AND tenant_id=${tenantId}::uuid`,
      ),
    );
    if (!run) throw notFound();
    await this.ensureQueued(run, tenantId);
    return run;
  }

  async list(
    context: OrcaRlsContext,
    tenantId: string,
  ): Promise<ForecastRun[]> {
    return this.db.withOrcaContext(context, (tx) =>
      tx.$queryRaw<ForecastRun[]>(
        Prisma.sql`SELECT ${PROJECTION} FROM demand_forecast_runs WHERE tenant_id=${tenantId}::uuid ORDER BY created_at DESC,id DESC LIMIT 100`,
      ),
    );
  }

  async claim(id: string, input: DemandForecastJobInput): Promise<boolean> {
    return this.db.withSystemJobContext(
      'demand_forecast',
      'inventory.read',
      async (tx) => {
        const changed =
          await tx.$executeRaw`UPDATE demand_forecast_runs SET status='RUNNING',updated_at=now() WHERE id=${id}::uuid AND tenant_id=${input.tenantId}::uuid AND product_id=${input.productId}::uuid AND region=${input.region} AND forecast_start_date=${input.forecastStartDate}::date AND status='QUEUED'`;
        return changed === 1;
      },
      { jobId: id, tenantId: input.tenantId },
    );
  }

  async finish(
    id: string,
    tenantId: string,
    result: DemandForecastJobResult | null,
  ): Promise<void> {
    const finalStatus = result?.status ?? 'FAILED';
    await this.db.withSystemJobContext(
      'demand_forecast',
      'inventory.read',
      (tx) =>
        tx.$executeRaw`UPDATE demand_forecast_runs SET status=${finalStatus},result=${result ? JSON.stringify(result) : null}::jsonb,updated_at=now() WHERE id=${id}::uuid AND tenant_id=${tenantId}::uuid AND status='RUNNING'`,
      { jobId: id, tenantId },
    );
    const topic =
      finalStatus === 'FAILED' || finalStatus === 'PROVIDER_UNAVAILABLE'
        ? 'ai.forecast_failed'
        : 'ai.forecast_completed';
    void this.realtime
      ?.emitDomainSignal({
        dedupKey: `forecast:${id}:${topic}`,
        topic,
        tenantId,
        payload: {
          jobId: id,
          status: finalStatus,
        },
      })
      .catch(() => undefined);
  }

  /** Serializes quota, duplicate and retry checks for one seller across API processes. */
  private async lockSeller(tx: Transaction, tenantId: string): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 7315))::text`;
  }

  private async requireActiveProduct(
    tx: Transaction,
    tenantId: string,
    productId: string,
  ): Promise<void> {
    const product = await tx.product.findFirst({
      where: { tenantId, id: productId, isActive: true, deletedAt: null },
      select: { id: true },
    });
    if (!product) throw notFound();
  }

  /**
   * Adding with the run id is idempotent. A job that failed before its claim (for example a
   * database outage) is retried; the worker claim still guarantees one model call per attempt.
   */
  private async ensureQueued(
    run: ForecastRun,
    tenantId: string,
  ): Promise<void> {
    if (run.status !== 'QUEUED') return;
    const job = await this.queue.getJob(run.jobId);
    if (job) {
      if (await job.isFailed()) await job.retry('failed');
      return;
    }
    await this.queue.add(
      DEMAND_FORECAST_JOB,
      {
        tenantId,
        productId: run.productId,
        region: run.region,
        forecastStartDate: run.forecastStartDate,
        persisted: true,
      },
      {
        jobId: run.jobId,
        attempts: 1,
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );
  }
}
