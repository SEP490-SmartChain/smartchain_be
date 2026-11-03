import 'reflect-metadata';
import {
  calculateFreight,
  chargeableWeight,
  laneFor,
  parsePolicy,
  validateBands,
} from './freight';

const measurements = {
  weightGram: 1000,
  lengthCm: '10',
  widthCm: '10',
  heightCm: '10',
};
const policy = {
  version: 1 as const,
  divisor: 5000,
  roundingGram: 500,
  returnFeeVnd: '13000',
  declaredValuePpm: 1000,
};
const band = {
  minWeightG: 0,
  maxWeightG: null,
  includedWeightG: 1000,
  stepWeightG: 500,
  basePriceVnd: '22000',
  stepPriceVnd: '5000',
};
describe('Freight rating', () => {
  it('rejects an amount exceeding Decimal(20,0) rather than silently rounding it', () => {
    expect(() =>
      calculateFreight(
        { ...measurements, weightGram: 2000000 },
        {
          ...band,
          basePriceVnd: '99999999999999999999',
          stepWeightG: 1,
          stepPriceVnd: '1',
        },
        policy,
        'OUTBOUND',
      ),
    ).toThrow('MONEY_LIMIT');
  });
  it('uses the actual warehouse province and region', () => {
    expect(laneFor('79', '79', 'SOUTH', 'SOUTH')).toBe('INTRA_PROVINCE');
    expect(laneFor('79', '80', 'SOUTH', 'SOUTH')).toBe('INTRA_REGION');
    expect(laneFor('79', '01', 'SOUTH', 'NORTH')).toBe('INTER_REGION');
    expect(() => laneFor('79', '01', 'SOUTH', '')).toThrow('UNKNOWN_REGION');
  });
  it('rounds the greater of actual and volumetric weight before pricing', () => {
    expect(
      calculateFreight(measurements, band, policy, 'OUTBOUND').totalVnd,
    ).toBe('22000');
    expect(
      calculateFreight(
        { ...measurements, weightGram: 1001 },
        band,
        policy,
        'OUTBOUND',
      ).totalVnd,
    ).toBe('27000');
    expect(
      chargeableWeight(
        { ...measurements, lengthCm: '30', widthCm: '30', heightCm: '30' },
        policy,
      ).roundedWeightGram,
    ).toBe(5500);
  });
  it('separates return and declared value charges from COD and outbound freight', () => {
    expect(
      calculateFreight(measurements, band, policy, 'RETURN', '1000000'),
    ).toMatchObject({
      freightVnd: '22000',
      returnFeeVnd: '13000',
      declaredValueFeeVnd: '1000',
      totalVnd: '36000',
    });
    expect(
      calculateFreight(measurements, band, policy, 'OUTBOUND').returnFeeVnd,
    ).toBe('0');
  });
  it('keeps large integer VND exact', () => {
    expect(
      calculateFreight(
        measurements,
        { ...band, basePriceVnd: '9007199254740993' },
        policy,
        'OUTBOUND',
      ).totalVnd,
    ).toBe('9007199254740993');
  });
  it('rejects invalid measurements, policies, gaps and overlaps', () => {
    expect(() =>
      chargeableWeight({ ...measurements, widthCm: '0' }, policy),
    ).toThrow('INVALID_MEASUREMENTS');
    expect(() => parsePolicy({ ...policy, divisor: 0 })).toThrow(
      'INVALID_POLICY',
    );
    expect(() =>
      validateBands([
        { ...band, maxWeightG: 1000 },
        { ...band, minWeightG: 999 },
      ]),
    ).toThrow('BAND_OVERLAP');
    expect(() =>
      validateBands([
        { ...band, maxWeightG: 1000 },
        { ...band, minWeightG: 1001 },
      ]),
    ).toThrow('BAND_GAP');
    expect(() =>
      calculateFreight(
        measurements,
        { ...band, maxWeightG: 1000 },
        policy,
        'OUTBOUND',
      ),
    ).toThrow('MISSING_BAND');
  });
});
