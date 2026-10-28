import 'reflect-metadata';
import { CarrierSimulationService } from './carrier-simulation.service';

const primary = '00000000-0000-4000-8000-000000000001';
const fallback = '00000000-0000-4000-8000-000000000002';
const band = () => ({
  minWeightG: 0,
  maxWeightG: null,
  includedWeightG: 1000,
  stepWeightG: 500,
  basePriceVnd: '20000',
  stepPriceVnd: '5000',
});
const tariff = (serviceId = primary) => ({
  serviceId,
  version: 'sample-v1',
  eligible: true,
  policy: {
    version: 1,
    divisor: 5000,
    roundingGram: 500,
    returnFeeVnd: '10000',
    declaredValuePpm: 10000,
  },
  bands: [band()],
});
const input = (override: Record<string, unknown> = {}) => ({
  measurements: {
    weightGram: 1200,
    lengthCm: '10',
    widthCm: '10',
    heightCm: '10',
  },
  direction: 'OUTBOUND',
  declaredValueVnd: '100000',
  tariffs: [tariff(), tariff(fallback)],
  ...override,
});
const service = new CarrierSimulationService();

describe('CarrierSimulationService.preview', () => {
  it('uses the existing rating calculation and preserves primary/fallback order without mutating input', () => {
    const value = input();
    const before = JSON.stringify(value);
    expect(service.preview(value, [primary, fallback])).toMatchObject({
      basis: 'SIMULATED_INPUT',
      selectedServiceId: primary,
      candidates: [
        {
          serviceId: primary,
          status: 'QUOTED',
          totalVnd: '26000',
          roundedWeightG: 1500,
          tariffVersion: 'sample-v1',
        },
        { serviceId: fallback, status: 'QUOTED' },
      ],
    });
    expect(JSON.stringify(value)).toBe(before);
  });
  it('calculates volumetric and return/declared-value charges with integer VND', () => {
    const result = service.preview(
      input({
        measurements: {
          weightGram: 1000,
          lengthCm: '50',
          widthCm: '40',
          heightCm: '30',
        },
        direction: 'RETURN',
      }),
      [primary, fallback],
    );
    expect(result.candidates[0]).toMatchObject({
      roundedWeightG: 12000,
      totalVnd: '141000',
    });
  });
  it('uses fallback only when the earlier simulated service is unavailable', () => {
    expect(
      service.preview(
        input({
          tariffs: [{ ...tariff(), eligible: false }, tariff(fallback)],
        }),
        [primary, fallback],
      ),
    ).toMatchObject({
      selectedServiceId: fallback,
      candidates: [
        {
          status: 'UNAVAILABLE',
          reason: 'SIMULATED_SERVICE_UNAVAILABLE',
          totalVnd: null,
        },
        { status: 'QUOTED' },
      ],
    });
  });
  it('reports missing tariffs or weight bands without fabricating a price or booking', () => {
    expect(service.preview(input({ tariffs: [] }), [primary])).toMatchObject({
      selectedServiceId: null,
      candidates: [{ reason: 'MISSING_TARIFF', totalVnd: null }],
    });
    expect(
      service.preview(
        input({
          tariffs: [{ ...tariff(), bands: [{ ...band(), maxWeightG: 1000 }] }],
        }),
        [primary],
      ),
    ).toMatchObject({
      selectedServiceId: null,
      candidates: [{ reason: 'MISSING_BAND', totalVnd: null }],
    });
  });
  it.each([
    { tenantId: 'spoof' },
    {
      measurements: {
        weightGram: 0,
        lengthCm: '1',
        widthCm: '1',
        heightCm: '1',
      },
    },
    {
      measurements: {
        weightGram: 1,
        lengthCm: '0',
        widthCm: '1',
        heightCm: '1',
      },
    },
    { direction: 'SIDEWAYS' },
    { declaredValueVnd: '01' },
    { tariffs: [tariff(), tariff()] },
    { tariffs: [tariff('foreign')] },
    { tariffs: [{ ...tariff(), credentials: 'must-not-be-accepted' }] },
    {
      tariffs: [
        { ...tariff(), policy: { ...tariff().policy, actorScope: 'SYSTEM' } },
      ],
    },
  ])('rejects invalid or authority-bearing simulated inputs %j', (override) => {
    expect(() => service.preview(input(override), [primary, fallback])).toThrow(
      expect.objectContaining({ code: 'RULES.INVALID_FACTS' }),
    );
  });
  it('rejects overlapping bands and invalid measurements even for unavailable services', () => {
    expect(() =>
      service.preview(
        input({ tariffs: [{ ...tariff(), bands: [band(), band()] }] }),
        [primary],
      ),
    ).toThrow(expect.objectContaining({ code: 'RATING.BAND_OVERLAP' }));
    expect(() =>
      service.preview(
        input({
          tariffs: [],
          measurements: {
            weightGram: 1,
            lengthCm: 'NaN',
            widthCm: '1',
            heightCm: '1',
          },
        }),
        [primary],
      ),
    ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_FACTS' }));
  });
});
