import { ConfigService } from '@nestjs/config';
import type { PrismaService } from '@orca/db';
import type {
  DemandForecastInput,
  DemandForecastPrediction,
} from '@orca/shared';
import {
  DemandForecastService,
  type DemandForecastJobInput,
} from './demand-forecast.service';

const input: DemandForecastJobInput = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  productId: '22222222-2222-4222-8222-222222222222',
  region: 'NORTH',
  forecastStartDate: '2026-11-01',
};

function setup(isEnabled: boolean) {
  const withSystemJobContext = jest.fn();
  const predict = jest.fn<
    Promise<DemandForecastPrediction | null>,
    [DemandForecastInput]
  >();
  const service = new DemandForecastService(
    { withSystemJobContext } as unknown as PrismaService,
    new ConfigService({ DEMAND_FORECAST_ENABLED: isEnabled }),
    { predict },
  );
  return { service, withSystemJobContext, predict };
}

describe('DemandForecastService', () => {
  it('does not read PostgreSQL or call the model when disabled', async () => {
    const { service, withSystemJobContext, predict } = setup(false);
    await expect(service.run('1', input)).resolves.toEqual({
      status: 'DISABLED',
      fallback: 'FORMULA_30D',
    });
    expect(withSystemJobContext).not.toHaveBeenCalled();
    expect(predict).not.toHaveBeenCalled();
  });

  it.each(
    [
      [{ date: '2026-09-01', provinceCode: '01', units: 6 }],
      [
        { date: '2026-08-03', provinceCode: '01', units: 5 },
        { date: '2026-09-01', provinceCode: 'unmapped', units: 7 },
      ],
    ].map((sales) => ({ sales })),
  )(
    'skips inference with insufficient or unmapped history',
    async ({ sales }) => {
      const { service, withSystemJobContext, predict } = setup(true);
      withSystemJobContext.mockResolvedValue(sales);
      await expect(service.run('2', input)).resolves.toEqual({
        status: 'INSUFFICIENT_DATA',
        fallback: 'FORMULA_30D',
      });
      expect(predict).not.toHaveBeenCalled();
    },
  );

  it('returns the baseline signal for an unavailable model', async () => {
    const { service, withSystemJobContext, predict } = setup(true);
    withSystemJobContext.mockResolvedValue([
      { date: '2026-08-03', provinceCode: '01', units: 5 },
    ]);
    predict.mockResolvedValue(null);
    await expect(service.run('3', input)).resolves.toEqual({
      status: 'PROVIDER_UNAVAILABLE',
      fallback: 'FORMULA_30D',
    });
    expect(withSystemJobContext).toHaveBeenCalledWith(
      'demand_forecast',
      'inventory.read',
      expect.any(Function),
      { jobId: '3', tenantId: input.tenantId },
    );
    expect(predict).toHaveBeenCalledTimes(1);
  });

  it('propagates database failures before any egress', async () => {
    const { service, withSystemJobContext, predict } = setup(true);
    const failure = new Error('Synthetic database failure');
    withSystemJobContext.mockRejectedValue(failure);
    await expect(service.run('4', input)).rejects.toBe(failure);
    expect(predict).not.toHaveBeenCalled();
  });
});
