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
  it('reads actual history for an aligned fractional baseline without calling a disabled model', async () => {
    const { service, withSystemJobContext, predict } = setup(false);
    withSystemJobContext.mockResolvedValue({
      sales: [
        { date: '2026-08-03', provinceCode: '01', units: 5 },
        { date: '2026-10-31', provinceCode: '01', units: 10 },
      ],
      productName: 'Synthetic SKU',
    });
    const result = await service.run('1', input);
    expect(result).toMatchObject({
      status: 'DISABLED',
      fallback: 'WEEKDAY_TREND_V1',
    });
    if (result.status !== 'DISABLED') throw new Error('Unexpected status');
    expect(result.history).toHaveLength(90);
    expect(result.baseline).toHaveLength(30);
    expect(result.baseline?.[0]?.date).toBe('2026-11-01');
    expect(result.baseline?.[29]?.date).toBe('2026-11-30');
    // The single recent sale (Saturday 31/10) drives both level and weekly shape.
    expect(
      result.baseline?.find((point) => point.date === '2026-11-07')?.units,
    ).toBeGreaterThan(0);
    expect(
      result.baseline?.find((point) => point.date === '2026-11-02')?.units,
    ).toBe(0);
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
      withSystemJobContext.mockResolvedValue({
        sales,
        productName: 'Synthetic SKU',
      });
      await expect(service.run('2', input)).resolves.toEqual({
        status: 'INSUFFICIENT_DATA',
        fallback: 'WEEKDAY_TREND_V1',
      });
      expect(predict).not.toHaveBeenCalled();
    },
  );

  it('returns DISABLED instead of INSUFFICIENT_DATA when the model is disabled', async () => {
    const { service, withSystemJobContext, predict } = setup(false);
    withSystemJobContext.mockResolvedValue({
      sales: [],
      productName: 'Synthetic SKU',
    });

    await expect(service.run('4', input)).resolves.toEqual({
      status: 'DISABLED',
      fallback: 'WEEKDAY_TREND_V1',
    });
    expect(predict).not.toHaveBeenCalled();
  });

  it('returns the baseline signal for an unavailable model', async () => {
    const { service, withSystemJobContext, predict } = setup(true);
    withSystemJobContext.mockResolvedValue({
      sales: [{ date: '2026-08-03', provinceCode: '01', units: 5 }],
      productName: 'Synthetic SKU',
    });
    predict.mockResolvedValue(null);
    const result = await service.run('3', input);
    expect(result).toMatchObject({
      status: 'PROVIDER_UNAVAILABLE',
      fallback: 'WEEKDAY_TREND_V1',
    });
    if (result.status !== 'PROVIDER_UNAVAILABLE')
      throw new Error('Unexpected forecast status');
    expect(result.history).toHaveLength(90);
    expect(result.baseline).toHaveLength(30);
    expect(withSystemJobContext).toHaveBeenCalledWith(
      'demand_forecast',
      'inventory.read',
      expect.any(Function),
      { jobId: '3', tenantId: input.tenantId },
    );
    expect(predict).toHaveBeenCalledTimes(1);
  });

  it('sends the product name, region and baseline to the model but no other seller data', async () => {
    const { service, withSystemJobContext, predict } = setup(true);
    withSystemJobContext.mockResolvedValue({
      sales: [{ date: '2026-08-03', provinceCode: '01', units: 5 }],
      productName: 'Mứt dừa non 500g',
    });
    predict.mockResolvedValue(null);

    await service.run('5', input);

    expect(predict).toHaveBeenCalledWith({
      history: expect.any(Array),
      horizonDays: 30,
      context: {
        productName: 'Mứt dừa non 500g',
        region: 'NORTH',
        baseline: expect.arrayContaining([
          expect.objectContaining({ date: '2026-11-01' }),
        ]),
      },
    });
  });

  it('omits market context when the product name is unavailable', async () => {
    const { service, withSystemJobContext, predict } = setup(true);
    withSystemJobContext.mockResolvedValue({
      sales: [{ date: '2026-08-03', provinceCode: '01', units: 5 }],
      productName: null,
    });
    predict.mockResolvedValue(null);

    await service.run('6', input);

    expect(predict.mock.calls[0]?.[0]).not.toHaveProperty('context');
  });

  it('propagates database failures before any egress', async () => {
    const { service, withSystemJobContext, predict } = setup(true);
    const failure = new Error('Synthetic database failure');
    withSystemJobContext.mockRejectedValue(failure);
    await expect(service.run('4', input)).rejects.toBe(failure);
    expect(predict).not.toHaveBeenCalled();
  });
});
