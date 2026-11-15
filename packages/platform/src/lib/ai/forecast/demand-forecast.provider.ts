import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DemandForecastModel,
  type DemandForecastInput,
  type DemandForecastPoint,
  type DemandForecastPrediction,
} from '@orca/shared';

const RESPONSE_LIMIT_BYTES = 32 * 1024;
const DAY_MS = 86_400_000;

async function readResponse(
  body: ReadableStream<Uint8Array>,
): Promise<string | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      bytes += chunk.value.byteLength;
      if (bytes > RESPONSE_LIMIT_BYTES) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

function parseForecast(
  raw: unknown,
  modelVersion: string,
  lastHistoryDayMs: number,
  horizonDays: number,
): DemandForecastPrediction | null {
  if (
    typeof raw !== 'object' ||
    raw === null ||
    !('modelVersion' in raw) ||
    raw.modelVersion !== modelVersion ||
    !('forecast' in raw) ||
    !Array.isArray(raw.forecast) ||
    raw.forecast.length !== horizonDays
  ) {
    return null;
  }
  const rows: unknown[] = raw.forecast;
  const forecast: DemandForecastPoint[] = [];
  for (const [index, row] of rows.entries()) {
    const date = new Date(lastHistoryDayMs + (index + 1) * DAY_MS)
      .toISOString()
      .slice(0, 10);
    if (
      typeof row !== 'object' ||
      row === null ||
      !('date' in row) ||
      row.date !== date ||
      !('units' in row) ||
      typeof row.units !== 'number' ||
      !Number.isFinite(row.units) ||
      row.units < 0
    ) {
      return null;
    }
    forecast.push({ date, units: row.units });
  }
  return { modelVersion, forecast };
}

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
