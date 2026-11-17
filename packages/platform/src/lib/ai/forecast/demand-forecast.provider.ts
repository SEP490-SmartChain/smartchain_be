import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DemandForecastModel,
  type DemandForecastInput,
  type DemandForecastPrediction,
} from '@orca/shared';

import { parseForecast, readResponse } from './demand-forecast-response';

@Injectable()
export class DemandForecastProvider extends DemandForecastModel {
  constructor(private readonly config: ConfigService) {
    super();
  }

  override async predict(
    input: DemandForecastInput,
  ): Promise<DemandForecastPrediction | null> {
    const endpoint = this.config.get<string>('DEMAND_FORECAST_ENDPOINT') ?? '';
    const apiKey = this.config.get<string>('DEMAND_FORECAST_API_KEY') ?? '';
    const modelVersion =
      this.config.get<string>('DEMAND_FORECAST_MODEL_ID') ?? '';
    const timeoutMs = Number(
      this.config.get('DEMAND_FORECAST_TIMEOUT_MS') ?? 10000,
    );
    const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
    if (
      url?.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^[A-Za-z0-9._~+/=-]+$/.test(apiKey) ||
      !modelVersion ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1000 ||
      timeoutMs > 30000
    ) {
      throw new Error('Invalid demand forecast provider configuration');
    }

    const lastHistoryDay = input.history.at(-1)?.date ?? '';
    const lastHistoryDayMs = Date.parse(`${lastHistoryDay}T00:00:00Z`);
    if (!Number.isFinite(lastHistoryDayMs)) {
      throw new Error('Demand forecast history requires a valid final date');
    }
    const request = JSON.stringify({
      history: input.history.map(({ date, units }) => ({ date, units })),
      horizonDays: input.horizonDays,
    });

    let raw: unknown;
    try {
      const response = await fetch(url.href, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: request,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        return null;
      }
      if (!response.body) return null;
      const text = await readResponse(response.body);
      if (text === null) return null;
      raw = JSON.parse(text);
    } catch (error) {
      if (
        error instanceof TypeError ||
        error instanceof SyntaxError ||
        (error instanceof DOMException &&
          ['AbortError', 'TimeoutError'].includes(error.name))
      ) {
        return null;
      }
      throw error;
    }
    return parseForecast(
      raw,
      modelVersion,
      lastHistoryDayMs,
      input.horizonDays,
    );
  }
}
