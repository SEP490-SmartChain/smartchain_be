import type { Job } from 'bullmq';
import {
  DEMAND_FORECAST_JOB,
  DemandForecastProcessor,
} from './demand-forecast-worker.module';
import type { DemandForecastService } from './services/demand-forecast.service';

const input = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  productId: '22222222-2222-4222-8222-222222222222',
  region: 'NORTH',
  forecastStartDate: '2026-11-11',
};
const clock = { now: () => new Date('2026-11-10T17:00:00Z') };

function job(
  options: Partial<Pick<Job<unknown>, 'name' | 'id' | 'opts' | 'data'>> = {},
): Job<unknown> {
  return {
    id: '42',
    name: DEMAND_FORECAST_JOB,
    data: input,
    opts: {},
    ...options,
  } as Job<unknown>;
}

describe('DemandForecastProcessor', () => {
  it('dispatches a validated internal job and projects allowed fields', async () => {
    const result = { status: 'DISABLED', fallback: 'FORMULA_30D' };
    const run = jest.fn().mockResolvedValue(result);
    const processor = new DemandForecastProcessor(
      { run } as unknown as DemandForecastService,
      clock,
    );
    await expect(
      processor.process(job({ data: { ...input, ignored: true } })),
    ).resolves.toEqual(result);
    expect(run).toHaveBeenCalledWith('42', input);
  });

  it.each([
    { name: 'unknown' },
    { id: '' },
    { opts: { attempts: 2 } },
    { data: { ...input, tenantId: 'invalid' } },
    { data: { ...input, region: 'invalid' } },
    { data: { ...input, forecastStartDate: '2026-02-29' } },
    { data: { ...input, forecastStartDate: '2026-11-12' } },
    { data: { ...input, forecastStartDate: '0001-01-01' } },
  ])(
    'rejects invalid job %o without calling the service',
    async (overrides) => {
      const run = jest.fn();
      const processor = new DemandForecastProcessor(
        { run } as unknown as DemandForecastService,
        clock,
      );
      await expect(processor.process(job(overrides))).rejects.toThrow(
        'INVENTORY.INVALID_DEMAND_FORECAST_JOB',
      );
      expect(run).not.toHaveBeenCalled();
    },
  );
});
