import type { DemandForecastPoint } from '@orca/shared';

/** Deterministic forecast used when AI is off and as the anchor for AI market adjustments. */
export const DEMAND_BASELINE_METHOD = 'WEEKDAY_TREND_V1';

const DAY_MS = 86_400_000;
const LEVEL_DAYS = 28;
const SEASON_DAYS = 56;
/** The trend may move the level by at most this share over the forecast horizon. */
const MAX_TREND_SHARE = 0.3;

function mean(values: readonly number[]): number {
  return values.length
    ? values.reduce((total, value) => total + value, 0) / values.length
    : 0;
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/**
 * WEEKDAY_TREND_V1: level = mean of the last 28 days; trend = change versus the previous
 * 28 days, capped at ±30% of the level over the horizon; weekly shape = each weekday's
 * mean over the last 56 days divided by the overall mean. History must be daily, oldest
 * first, and end the day before `forecastStartDate`.
 */
export function weekdayTrendBaseline(
  history: readonly DemandForecastPoint[],
  forecastStartDate: string,
  horizonDays: number,
): DemandForecastPoint[] {
  const units = history.map((point) => point.units);
  const recent = units.slice(-LEVEL_DAYS);
  const previous = units.slice(-2 * LEVEL_DAYS, -LEVEL_DAYS);
  const level = mean(recent);
  // Distance from the centre of the level window to the last forecast day.
  const reach = LEVEL_DAYS / 2 + horizonDays;
  const maxSlope = (level * MAX_TREND_SHARE) / reach;
  const rawSlope =
    previous.length === LEVEL_DAYS ? (level - mean(previous)) / LEVEL_DAYS : 0;
  const slope = Math.max(-maxSlope, Math.min(maxSlope, rawSlope));

  const season = history.slice(-SEASON_DAYS);
  const seasonMean = mean(season.map((point) => point.units));
  const factors = Array.from({ length: 7 }, (_, day) => {
    const sameDay = season.filter((point) => weekday(point.date) === day);
    return seasonMean > 0 && sameDay.length
      ? mean(sameDay.map((point) => point.units)) / seasonMean
      : 1;
  });

  return Array.from({ length: horizonDays }, (_, offset) => {
    const date = addDays(forecastStartDate, offset);
    const trended = Math.max(0, level + slope * (LEVEL_DAYS / 2 + offset));
    const value = trended * (factors[weekday(date)] ?? 1);
    return { date, units: Math.round(value * 100) / 100 };
  });
}
