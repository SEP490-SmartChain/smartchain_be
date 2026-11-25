import { MockProfileDto } from './mock3pl.dto';
import { priceMockParcel } from './mock-pricing';

const parcel = {
  scenarioId: 'test',
  weightGram: 1000,
  lengthCm: '10',
  widthCm: '10',
  heightCm: '10',
  codVnd: '100000',
  originProvince: 'Thành phố Hà Nội',
};
describe('Simulator purchase tariff', () => {
  it.each([
    ['Ha Noi', '19000', 'SAME_PROVINCE'],
    ['Hải Phòng', '25000', 'INTRA_REGION'],
    ['Hồ Chí Minh', '35000', 'INTER_REGION'],
  ])(
    'quotes %s using the configured lane',
    (destinationProvince, fee, route) => {
      expect(
        priceMockParcel(
          { ...parcel, destinationProvince },
          new MockProfileDto(),
        ),
      ).toMatchObject({ chargedFeeVnd: fee, route, chargeableWeightG: 1000 });
    },
  );
  it('uses volumetric weight and rounds the additional weight step upwards', () => {
    expect(
      priceMockParcel(
        {
          ...parcel,
          destinationProvince: 'Hà Nội',
          lengthCm: '30',
          widthCm: '30',
          heightCm: '30',
        },
        new MockProfileDto(),
      ),
    ).toMatchObject({ chargeableWeightG: 4500, chargedFeeVnd: '36500' });
    expect(
      priceMockParcel(
        { ...parcel, destinationProvince: 'Hà Nội', weightGram: 1001 },
        new MockProfileDto(),
      ).chargedFeeVnd,
    ).toBe('21500');
  });
  it('calculates COD with exact integer arithmetic above the safe-number range', () => {
    const profile = Object.assign(new MockProfileDto(), {
      codFeeBasisPoints: 3333,
    });
    expect(
      priceMockParcel(
        { ...parcel, codVnd: '99999999999999', destinationProvince: 'Hà Nội' },
        profile,
      ),
    ).toMatchObject({
      codFeeVnd: '33330000000000',
      chargedFeeVnd: '33330000019000',
    });
  });
  it('uses configurable regional groups and fees', () => {
    const profile = Object.assign(new MockProfileDto(), {
      northProvinces: 'A,B',
      intraRegionFeeVnd: '12000',
    });
    expect(
      priceMockParcel(
        { ...parcel, originProvince: 'A', destinationProvince: 'B' },
        profile,
      ).chargedFeeVnd,
    ).toBe('12000');
  });
  it('rejects zero dimensions', () => {
    expect(() =>
      priceMockParcel({ ...parcel, lengthCm: '0' }, new MockProfileDto()),
    ).toThrow('INVALID_DIMENSIONS');
  });
});
