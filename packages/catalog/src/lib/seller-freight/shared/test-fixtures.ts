import type {
  SellerCarrierQuoteMaterial,
  SellerGeoNode,
  SellerOriginInfo,
} from './ports';

export function makeSellerOriginFixture(
  overrides: Partial<SellerOriginInfo> = {},
): SellerOriginInfo {
  return {
    id: '00000400-0000-4000-8000-000000000001',
    code: 'HCM-01',
    name: 'Kho Thủ Đức',
    ...overrides,
  };
}

export function makeSellerGeoNode(
  wardCode: string,
  wardName: string,
  provinceCode: string,
  provinceName: string,
): SellerGeoNode {
  return {
    code: wardCode,
    type: 'WARD',
    name: wardName,
    parent: {
      code: provinceCode,
      type: 'PROVINCE',
      name: provinceName,
      parent: null,
      locationMappings: [],
    },
    locationMappings: [],
  };
}

export function makeSellerCarrierMaterialFixture(
  overrides: Partial<SellerCarrierQuoteMaterial> = {},
): SellerCarrierQuoteMaterial {
  return {
    origin: makeSellerOriginFixture(overrides.origin),
    originGeo:
      overrides.originGeo ??
      makeSellerGeoNode('79001', 'Phường Bến Nghé', '79', 'Hồ Chí Minh'),
    destinationGeo:
      overrides.destinationGeo ??
      makeSellerGeoNode('01001', 'Phường Phúc Xá', '01', 'Hà Nội'),
    accounts: overrides.accounts ?? [
      {
        id: '00001220-0000-4000-8000-000000000001',
        carrierId: '00001200-0000-4000-8000-000000000001',
        carrierCode: 'GHN',
        environment: 'SANDBOX',
        keyVersion: 'v1',
        encryptedCredentials: { ciphertext: 'synthetic-not-real' },
        pickupMapping: { shop_id: '123' },
      },
      {
        id: '00001220-0000-4000-8000-000000000002',
        carrierId: '00001200-0000-4000-8000-000000000002',
        carrierCode: 'GHTK',
        environment: 'SANDBOX',
        keyVersion: 'v1',
        encryptedCredentials: { ciphertext: 'synthetic-not-real' },
        pickupMapping: {},
      },
    ],
    services: overrides.services ?? [
      {
        id: '00001210-0000-4000-8000-000000000001',
        code: '2',
        carrierId: '00001200-0000-4000-8000-000000000001',
        maxWeightG: 50000,
        maxLengthCm: 150,
        maxWidthCm: 150,
        maxHeightCm: 150,
        maxDimensionSumCm: 300,
      },
      {
        id: '00001210-0000-4000-8000-000000000002',
        code: 'ROAD',
        carrierId: '00001200-0000-4000-8000-000000000002',
        maxWeightG: 20000,
        maxLengthCm: 100,
        maxWidthCm: 100,
        maxHeightCm: 100,
        maxDimensionSumCm: 200,
      },
    ],
    zones: overrides.zones ?? [
      {
        carrierId: '00001200-0000-4000-8000-000000000002',
        etaDays: 3,
      },
    ],
    rules: overrides.rules ?? [],
    endpoints: overrides.endpoints ?? [],
  };
}
