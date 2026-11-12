import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@orca/db';
import {
  DemandForecastModel,
  type DemandForecastPoint,
  type DemandForecastPrediction,
} from '@orca/shared';
import { MODEL_VERSION_30D_BASELINE } from '../domain/allocation-suggestion.types';
import {
  replenishmentProvinceRegions,
  type DemandForecastRegion,
} from '../domain/replenishment-province-regions';

const DAY_MS = 86_400_000;
const HISTORY_DAYS = 90;
const LOOKBACK_DAYS = 180;

export interface DemandForecastJobInput {
  readonly tenantId: string;
  readonly productId: string;
  readonly region: DemandForecastRegion;
  readonly forecastStartDate: string;
}

export type DemandForecastJobResult =
  | ({ readonly status: 'PREDICTED' } & DemandForecastPrediction)
  | {
      readonly status:
        | 'DISABLED'
        | 'INSUFFICIENT_DATA'
        | 'PROVIDER_UNAVAILABLE';
      readonly fallback: typeof MODEL_VERSION_30D_BASELINE;
    };

interface ProvincialDailySale extends DemandForecastPoint {
  readonly provinceCode: string;
}

// SQL already groups by Vietnam business date. Use UTC arithmetic on the date labels.
function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

@Injectable()
export class DemandForecastService {
  private readonly logger = new Logger(DemandForecastService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly config: ConfigService,
    private readonly model: DemandForecastModel,
  ) {}

  async run(
    jobId: string,
    input: DemandForecastJobInput,
  ): Promise<DemandForecastJobResult> {
    const fallback = MODEL_VERSION_30D_BASELINE;
    const enabled = this.config.get<boolean | string>(
      'DEMAND_FORECAST_ENABLED',
    );
    if (enabled !== true && enabled !== 'true') {
      return { status: 'DISABLED', fallback };
    }

    const { tenantId, productId, region, forecastStartDate } = input;
    const provinceRegions = replenishmentProvinceRegions(this.config);
    const lookbackStart = addDays(forecastStartDate, -LOOKBACK_DAYS);
    const historyStart = addDays(forecastStartDate, -HISTORY_DAYS);
    const sales = await this.db.withSystemJobContext(
      'demand_forecast',
      'inventory.read',
      (tx) =>
        tx.$queryRaw<ProvincialDailySale[]>(Prisma.sql`
        SELECT * FROM public.orca_demand_forecast_history(
          ${tenantId}::uuid, ${productId}::uuid, ${lookbackStart}::date, ${forecastStartDate}::date
        )`),
      { jobId, tenantId },
    );

    const regionalSales = new Map<string, number>();
    let coversWindowStart = false;
    for (const sale of sales) {
      if (sale.units <= 0) continue;
      if (!Object.hasOwn(provinceRegions, sale.provinceCode)) {
        return { status: 'INSUFFICIENT_DATA', fallback };
      }
      if (provinceRegions[sale.provinceCode] !== region) continue;
      if (sale.date <= historyStart) coversWindowStart = true;
      if (sale.date >= historyStart && sale.date < forecastStartDate) {
        regionalSales.set(
          sale.date,
          (regionalSales.get(sale.date) ?? 0) + sale.units,
        );
      }
    }
    if (!coversWindowStart || !regionalSales.size) {
      return { status: 'INSUFFICIENT_DATA', fallback };
    }

    const history = Array.from({ length: HISTORY_DAYS }, (_, offset) => {
      const date = addDays(historyStart, offset);
      return { date, units: regionalSales.get(date) ?? 0 };
    });
    const startedAt = performance.now();
    let outcome: 'PREDICTED' | 'PROVIDER_UNAVAILABLE' | 'FAILED' = 'FAILED';
    try {
      const prediction = await this.model.predict({ history, horizonDays: 30 });
      if (!prediction) {
        outcome = 'PROVIDER_UNAVAILABLE';
        return { status: outcome, fallback };
      }
      outcome = 'PREDICTED';
      return { status: outcome, ...prediction };
    } finally {
      this.logger.log({
        jobId,
        operation: 'predict-demand',
        outcome,
        durationMs: Math.round(performance.now() - startedAt),
      });
    }
  }
}
