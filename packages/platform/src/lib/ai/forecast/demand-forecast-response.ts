import type {
  DemandForecastPoint,
  DemandForecastPrediction,
} from '@orca/shared';

const RESPONSE_LIMIT_BYTES = 32 * 1024;
const DAY_MS = 86_400_000;

/** Reads a bounded UTF-8 body; null when it is too large. */
export async function readResponse(
  body: ReadableStream<Uint8Array>,
  limitBytes = RESPONSE_LIMIT_BYTES,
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
      if (bytes > limitBytes) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/** Validates exactly `horizonDays` consecutive non-negative points after the last history day. */
export function parseForecast(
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
