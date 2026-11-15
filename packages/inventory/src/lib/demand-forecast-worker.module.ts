import { BullModule, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, Module, type DynamicModule, type Type } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@orca/db';
import { UnrecoverableError, type Job } from 'bullmq';
import { InventoryClock } from './adapters/inventory-clock';
import { businessDate } from './domain/expiry-level';
import {
  DemandForecastService,
  type DemandForecastJobInput,
  type DemandForecastJobResult,
} from './services/demand-forecast.service';

export const DEMAND_FORECAST_QUEUE = 'q.ai.demand-forecast';
export const DEMAND_FORECAST_JOB = 'predict-demand';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// Keep the 180-day lookback and the 30 forecast dates within four-digit years.
const EARLIEST_FORECAST_DATE = '0001-06-30';
const LATEST_FORECAST_DATE = '9999-12-02';

function isForecastDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const instant = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(instant.getTime()) &&
    instant.toISOString().slice(0, 10) === value &&
    value >= EARLIEST_FORECAST_DATE &&
    value <= LATEST_FORECAST_DATE
  );
}

function parseJobInput(input: unknown): DemandForecastJobInput | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const { tenantId, productId, region, forecastStartDate } = input as Record<
    string,
    unknown
  >;
  if (
    typeof tenantId !== 'string' ||
    !UUID.test(tenantId) ||
    typeof productId !== 'string' ||
    !UUID.test(productId) ||
    (region !== 'NORTH' && region !== 'CENTRAL' && region !== 'SOUTH') ||
    !isForecastDate(forecastStartDate)
  )
    return null;
  return { tenantId, productId, region, forecastStartDate };
}

@Processor(DEMAND_FORECAST_QUEUE, { concurrency: 1, maxStalledCount: 0 })
export class DemandForecastProcessor extends WorkerHost {
  private readonly logger = new Logger(DemandForecastProcessor.name);

  constructor(
    private readonly forecast: DemandForecastService,
    private readonly clock: InventoryClock,
  ) {
    super();
  }

  override async process(job: Job<unknown>): Promise<DemandForecastJobResult> {
    const startedAt = performance.now();
    const input = parseJobInput(job.data);
    if (
      job.name !== DEMAND_FORECAST_JOB ||
      !job.id?.trim() ||
      !input ||
      input.forecastStartDate > businessDate(this.clock.now()) ||
      (job.opts.attempts ?? 1) > 1
    ) {
      this.logger.warn({
        jobId: job.id,
        outcome: 'REJECTED',
        errorCode: 'INVENTORY.INVALID_DEMAND_FORECAST_JOB',
        durationMs: Math.round(performance.now() - startedAt),
      });
      throw new UnrecoverableError('INVENTORY.INVALID_DEMAND_FORECAST_JOB');
    }
    let outcome: DemandForecastJobResult['status'] | 'FAILED' = 'FAILED';
    try {
      const result = await this.forecast.run(job.id, input);
      outcome = result.status;
      return result;
    } finally {
      this.logger.log({
        jobId: job.id,
        outcome,
        durationMs: Math.round(performance.now() - startedAt),
      });
    }
  }
}

@Module({})
export class DemandForecastWorkerModule {
  static register(providerModule: Type<unknown>): DynamicModule {
    return {
      module: DemandForecastWorkerModule,
      imports: [
        DbModule,
        ConfigModule,
        providerModule,
        BullModule.registerQueue({
          name: DEMAND_FORECAST_QUEUE,
          defaultJobOptions: {
            attempts: 1,
            removeOnComplete: 100,
            removeOnFail: 100,
          },
        }),
      ],
      providers: [
        DemandForecastProcessor,
        DemandForecastService,
        InventoryClock,
      ],
      exports: [BullModule],
    };
  }
}
