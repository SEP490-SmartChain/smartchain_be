import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';

import { RatingCatalogueService } from '@orca/catalog';
import { PrismaService, type OrcaPlatformRlsContext } from '@orca/db';

import { RatingCache } from '../adapters/rating-cache';
import { TariffRepository } from '../repositories/tariff.repository';
import { RatingService } from './rating.service';

jest.mock('@orca/catalog');
jest.mock('@orca/db');
jest.mock('../repositories/tariff.repository');
class UncachedRating extends RatingCache {
  override async load<T>(
    _scope: string,
    _snapshot: unknown,
    compute: () => T,
    validate: (value: unknown) => value is T,
  ): Promise<T> {
    const result = compute();
    if (!validate(result)) throw new Error('Invalid test quote');
    return result;
  }
}
const policy = {
  version: 1 as const,
  divisor: 5000,
  roundingGram: 500,
  returnFeeVnd: '13000',
  declaredValuePpm: 0,
};
const band = {
  id: 'line1',
  minWeightG: 0,
  maxWeightG: null,
  includedWeightG: 1000,
  stepWeightG: 500,
  basePriceVnd: '22000',
  stepPriceVnd: '5000',
  direction: 'OUTBOUND' as const,
  laneCode: 'INTRA_PROVINCE',
  policy,
  referenceBaseVnd: '25000',
  referenceStepVnd: '6000',
};
const context: OrcaPlatformRlsContext = {
  actorScope: 'PLATFORM',
  platformUserId: '11111111-1111-4111-8111-111111111111',
  action: 'tariff.read',
};
const parcel = {
  packageId: 'p1',
  warehouseId: 'w1',
  destinationProvince: '79',
  weightGram: 1000,
  lengthCm: '10',
  widthCm: '10',
  heightCm: '10',
  direction: 'OUTBOUND' as const,
  declaredValueVnd: '0',
};
describe('RatingService.preview', () => {
  let tariffs: jest.Mocked<TariffRepository>,
    catalogue: jest.Mocked<RatingCatalogueService>,
    service: RatingService;
  beforeEach(() => {
    const db = new PrismaService();
    catalogue = jest.mocked(new RatingCatalogueService(db));
    tariffs = jest.mocked(new TariffRepository(db, catalogue));
    const config = new ConfigService({
      RATING_PROVINCE_REGIONS_JSON: '{"79":"SOUTH","01":"NORTH"}',
    });
    service = new RatingService(
      tariffs,
      catalogue,
      config,
      new UncachedRating(config),
    );
    catalogue.origin.mockImplementation(async (_context, id) => ({
      id,
      provinceCode: id === 'w1' ? '79' : '01',
      region: id === 'w1' ? 'SOUTH' : 'NORTH',
    }));
    catalogue.zones.mockResolvedValue([{ carrierId: 'carrier', zone: 'Z1' }]);
    catalogue.services.mockResolvedValue([
      {
        id: 'service',
        carrierId: 'carrier',
        code: 'STANDARD',
        name: 'Standard',
        volumetricDivisor: 5000,
        maxWeightG: 20000,
        maxLengthCm: null,
        maxWidthCm: null,
        maxHeightCm: null,
        maxDimensionSumCm: null,
        carrier: {
          name: 'Carrier',
          code: 'GHN',
          monthlyPurchaseVolumeCount: 0,
        },
      },
    ]);
    tariffs.effective.mockResolvedValue({
      seller: {
        id: 'sell',
        version: 2,
        versionNo: 1,
        status: 'PUBLISHED',
        code: 'BASIC',
        effectiveFrom: '2026-10-01T00:00:00.000Z',
        effectiveTo: null,
        referenceSource: 'reference',
        bands: [
          band,
          {
            ...band,
            id: 'line2',
            laneCode: 'INTER_REGION',
            basePriceVnd: '35000',
          },
        ],
      },
      purchase: [
        {
          id: 'group',
          version: 2,
          status: 'PUBLISHED',
          carrierId: 'carrier',
          serviceId: 'service',
          zone: 'Z1',
          effectiveFrom: '2026-10-01T00:00:00.000Z',
          effectiveTo: null,
          volumeTierMin: 0,
          volumeTierMax: null,
          policy: { ...policy, returnFeeVnd: '10000' },
          bands: [{ ...band, basePriceVnd: '19000' }],
        },
      ],
    });
  });
  afterEach(() => jest.clearAllMocks());
  it('rates split parcels independently using their actual origin warehouses', async () => {
    const result = await service.preview(context, {
      sellerTariffId: 'sell',
      volumeCount: 0,
      parcels: [parcel, { ...parcel, packageId: 'p2', warehouseId: 'w2' }],
    });
    expect(result).toMatchObject({
      complete: true,
      sellerTotalVnd: '57000',
      preview: true,
    });
    expect(result.parcels[0]).toMatchObject({
      seller: { totalVnd: '22000' },
      candidates: [{ purchase: { totalVnd: '19000' } }],
    });
    expect(result.parcels[1]).toMatchObject({
      lane: 'INTER_REGION',
      seller: { totalVnd: '35000' },
    });
  });
  it('does not substitute seller prices for missing carrier rates', async () => {
    const data = await tariffs.effective(context, 'sell', new Date());
    tariffs.effective.mockResolvedValue({ ...data, purchase: [] });
    const result = await service.preview(context, {
      sellerTariffId: 'sell',
      volumeCount: 0,
      parcels: [parcel],
    });
    expect(result).toMatchObject({
      complete: false,
      parcels: [
        {
          seller: { totalVnd: '22000' },
          candidates: [{ eligible: false, purchase: null }],
        },
      ],
    });
  });
  it('does not silently total a split when one parcel cannot be rated', async () => {
    const result = await service.preview(context, {
      sellerTariffId: 'sell',
      volumeCount: 0,
      parcels: [
        parcel,
        { ...parcel, packageId: 'p2', destinationProvince: 'UNKNOWN' },
      ],
    });
    expect(result).toMatchObject({
      complete: false,
      sellerTotalVnd: null,
      parcels: [
        { complete: true },
        { packageId: 'p2', errorCode: 'RATING.UNKNOWN_REGION' },
      ],
    });
  });
  it('rejects duplicate package identities before reading tariffs', async () => {
    await expect(
      service.preview(context, {
        sellerTariffId: 'sell',
        volumeCount: 0,
        parcels: [parcel, parcel],
      }),
    ).rejects.toMatchObject({ code: 'RATING.DUPLICATE_PACKAGE' });
    expect(tariffs.effective).not.toHaveBeenCalled();
  });
  it('blocks a service when volumetric rather than actual weight exceeds its limit', async () => {
    const result = await service.preview(context, {
      sellerTariffId: 'sell',
      volumeCount: 0,
      parcels: [{ ...parcel, lengthCm: '60', widthCm: '60', heightCm: '60' }],
    });
    expect(result).toMatchObject({
      complete: false,
      parcels: [
        { candidates: [{ reason: 'RATING.SERVICE_LIMIT', purchase: null }] },
      ],
    });
  });
});
