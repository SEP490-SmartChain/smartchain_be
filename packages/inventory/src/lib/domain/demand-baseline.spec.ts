import { weekdayTrendBaseline } from './demand-baseline';

const DAY_MS = 86_400_000;
const start = '2026-11-16'; // Monday

function history(units: (date: string, index: number) => number) {
  return Array.from({ length: 90 }, (_, index) => {
    const date = new Date(
      Date.parse(`${start}T00:00:00Z`) - (90 - index) * DAY_MS,
    )
      .toISOString()
      .slice(0, 10);
    return { date, units: units(date, index) };
  });
}
const isWeekend = (date: string) =>
  [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
const total = (points: { units: number }[]) =>
  points.reduce((sum, point) => sum + point.units, 0);

describe('weekdayTrendBaseline', () => {
  it('returns the flat level for steady sales', () => {
    const result = weekdayTrendBaseline(
      history(() => 10),
      start,
      30,
    );

    expect(result).toHaveLength(30);
    expect(result[0]).toEqual({ date: '2026-11-16', units: 10 });
    expect(result[29]?.date).toBe('2026-12-15');
    expect(result.every((point) => point.units === 10)).toBe(true);
  });

  it('keeps the weekly shape so weekends forecast higher than weekdays', () => {
    const result = weekdayTrendBaseline(
      history((date) => (isWeekend(date) ? 14 : 6)),
      start,
      30,
    );

    const saturday = result.find((point) => point.date === '2026-11-21');
    const monday = result.find((point) => point.date === '2026-11-16');
    expect(saturday?.units).toBeCloseTo(14, 5);
    expect(monday?.units).toBeCloseTo(6, 5);
  });

  it('follows a rising trend above the last 30-day total', () => {
    const rising = history((_, index) => 5 + index / 10);

    const result = weekdayTrendBaseline(rising, start, 30);

    const last30 = total(rising.slice(-30));
    expect(total(result)).toBeGreaterThan(last30);
    expect(result[29]?.units ?? 0).toBeGreaterThan(result[0]?.units ?? 0);
  });

  it('caps an extreme trend at 30% of the level over the horizon', () => {
    const spike = history((_, index) => (index >= 62 ? 100 : 1));

    const result = weekdayTrendBaseline(spike, start, 30);

    expect(Math.max(...result.map((point) => point.units))).toBeLessThanOrEqual(
      130,
    );
  });

  it('never forecasts negative units for a falling series', () => {
    const falling = history((_, index) => Math.max(0, 40 - index));

    const result = weekdayTrendBaseline(falling, start, 30);

    expect(result.every((point) => point.units >= 0)).toBe(true);
  });

  it('returns zeros when nothing was sold', () => {
    const result = weekdayTrendBaseline(
      history(() => 0),
      start,
      30,
    );

    expect(total(result)).toBe(0);
  });
});
