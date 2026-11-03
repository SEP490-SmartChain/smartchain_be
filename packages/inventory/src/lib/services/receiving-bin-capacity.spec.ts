import { Prisma } from '@prisma/client';

import {
  receivingBinBlocker,
  type ReceivingBinCapacity,
} from './receiving-bin-capacity';

const bin: ReceivingBinCapacity = {
  id: '00000000-0000-4000-8000-000000000001',
  code: 'RECV-01',
  zoneId: '00000000-0000-4000-8000-000000000002',
  zoneType: 'RECEIVING',
  maxWeightG: '700',
  maxVolumeM3: '0.007000',
  availableWeightG: '700',
  availableVolumeM3: '0.007000',
  sellerAllowed: true,
};

describe('receiving bin eligibility', () => {
  it('permits an exact fit and rejects either exhausted physical limit', () => {
    const unitVolume = new Prisma.Decimal('0.001');
    expect(receivingBinBlocker(bin, 100, unitVolume, 7, false)).toBeNull();
    expect(
      receivingBinBlocker(
        { ...bin, availableWeightG: '699' },
        100,
        unitVolume,
        7,
        false,
      ),
    ).toBe('WEIGHT');
    expect(
      receivingBinBlocker(
        { ...bin, availableVolumeM3: '0.006999' },
        100,
        unitVolume,
        7,
        false,
      ),
    ).toBe('VOLUME');
  });

  it('does not round very large capacities or small volume demands into a false fit', () => {
    expect(
      receivingBinBlocker(
        {
          ...bin,
          availableWeightG: '9007199254740993',
          availableVolumeM3: '0.000002',
        },
        1,
        new Prisma.Decimal('0.000001'),
        3,
        false,
      ),
    ).toBe('VOLUME');
    expect(
      receivingBinBlocker(
        {
          ...bin,
          availableWeightG: '2147483646999999',
          availableVolumeM3: '1000000',
        },
        2147483647,
        new Prisma.Decimal('0.001'),
        1000000,
        false,
      ),
    ).toBe('WEIGHT');
  });

  it('blocks another Seller and requires quarantine even when capacity is sufficient', () => {
    expect(
      receivingBinBlocker(
        { ...bin, sellerAllowed: false },
        100,
        new Prisma.Decimal('0.001'),
        1,
        false,
      ),
    ).toBe('OWNER');
    expect(
      receivingBinBlocker(bin, 100, new Prisma.Decimal('0.001'), 1, true),
    ).toBe('ZONE');
    expect(
      receivingBinBlocker(
        { ...bin, zoneType: 'QUARANTINE' },
        100,
        new Prisma.Decimal('0.001'),
        1,
        true,
      ),
    ).toBeNull();
  });
});
