import { Prisma } from '@prisma/client';

import {
  chooseReceivingBins,
  receivingBinBlocker,
  type ReceivingBinCapacity,
  type ReceivingLoad,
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

describe('chooseReceivingBins', () => {
  const load: ReceivingLoad = {
    unitWeightG: 100,
    unitVolumeM3: new Prisma.Decimal('0.001'),
    primaryQty: 5,
    quarantineQty: 0,
    primaryRequiresQuarantine: false,
  };
  const quarantineBin: ReceivingBinCapacity = {
    ...bin,
    id: '00000000-0000-4000-8000-000000000003',
    code: 'QUAR-01',
    zoneType: 'QUARANTINE',
  };

  it('returns the first receiving bin that fits when no units are quarantined', () => {
    const full = {
      ...bin,
      id: '00000000-0000-4000-8000-000000000009',
      availableWeightG: '10',
    };

    expect(chooseReceivingBins([full, quarantineBin, bin], load)).toEqual({
      binId: bin.id,
    });
  });

  it('returns a distinct quarantine bin when accepted and quarantined units are mixed', () => {
    expect(
      chooseReceivingBins([bin, quarantineBin], { ...load, quarantineQty: 2 }),
    ).toEqual({ binId: bin.id, quarantineBinId: quarantineBin.id });
  });

  it('places a fully quarantined receipt only in a quarantine bin', () => {
    expect(
      chooseReceivingBins([bin, quarantineBin], {
        ...load,
        primaryRequiresQuarantine: true,
      }),
    ).toEqual({ binId: quarantineBin.id });
  });

  it('returns NO_RECEIVING_BIN when every receiving bin belongs to another Seller', () => {
    expect(
      chooseReceivingBins(
        [{ ...bin, sellerAllowed: false }, quarantineBin],
        load,
      ),
    ).toEqual({ blocker: 'NO_RECEIVING_BIN' });
  });

  it('returns NO_QUARANTINE_BIN when quarantined units have no eligible location', () => {
    expect(chooseReceivingBins([bin], { ...load, quarantineQty: 2 })).toEqual({
      blocker: 'NO_QUARANTINE_BIN',
    });
    expect(
      chooseReceivingBins([bin], { ...load, primaryRequiresQuarantine: true }),
    ).toEqual({ blocker: 'NO_QUARANTINE_BIN' });
  });
});
