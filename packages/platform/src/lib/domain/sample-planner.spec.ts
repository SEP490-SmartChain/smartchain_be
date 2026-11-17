import {
  planRateSamples,
  representativeRoutes,
  type SampleDefaultRoute,
  type SamplePlannerConfig,
} from './sample-planner';

const config: SamplePlannerConfig = {
  fallbackWeightPointsG: [500, 1_000, 2_000, 5_000],
  defaultRoutes: [],
  thresholdOffsetsG: [1],
  maxHistoryGroups: 100,
  maxSamplesPerWarehouse: 100,
  maxSamplesPerCarrier: 500,
  maxTotalSamples: 1000,
};
const warehouse = {
  warehouseId: 'wh-1',
  provinceCode: 'P1',
  wardCode: 'W1',
  regionCode: 'NORTH',
};
const services = [
  { id: 'svc-a', carrierId: 'carrier-a', maxWeightG: 20_000 },
  { id: 'svc-b', carrierId: 'carrier-b', maxWeightG: 20_000 },
];

describe('planRateSamples', () => {
  it('uses high volume historical order groups first and shares the same sample group across carriers', () => {
    const result = planRateSamples({
      warehouses: [warehouse],
      orderGroups: [
        {
          warehouseId: 'wh-1',
          destinationProvinceCode: 'P2',
          destinationWardCode: 'W2',
          originZone: 'NORTH',
          destinationZone: 'CENTRAL',
          weightG: 1_200,
          codValueVnd: 0,
          orderCount: 47,
        },
      ],
      services,
      thresholds: [],
      config,
    });

    expect(result).toHaveLength(2);
    expect(
      result.every(
        (sample) => sample.source === 'AUTO' && sample.sampleOrderCount === 47,
      ),
    ).toBe(true);
    expect(result[0]!.sampleGroupId).toBe(result[1]!.sampleGroupId);
    expect(
      new Set(result.map((sample) => sample.destinationDivisionCode)),
    ).toEqual(new Set(['W2']));
  });

  it('uses configurable cold start routes and weight points when there is no order history', () => {
    const result = planRateSamples({
      warehouses: [warehouse],
      destinationPoints: [
        { provinceCode: 'P2', divisionCode: 'W2', receiverArea: 'WARD' },
      ],
      orderGroups: [],
      services: [services[0]!],
      thresholds: [],
      config: {
        ...config,
        fallbackWeightPointsG: [600, 1_500],
        defaultRoutes: [
          {
            originProvinceCode: 'P1',
            destinationProvinceCode: 'P2',
            originZone: 'NORTH',
            destinationZone: 'CENTRAL',
            receiverArea: 'WARD',
          },
        ],
      },
    });

    expect(result.map((sample) => sample.weightG)).toEqual([600, 1_500]);
    expect(
      result.every(
        (sample) => sample.source === 'AUTO' && sample.sampleOrderCount === 0,
      ),
    ).toBe(true);
    expect(
      result.every(
        (sample) =>
          sample.originDivisionCode === 'W1' &&
          sample.destinationDivisionCode === 'W2',
      ),
    ).toBe(true);
  });

  it('adds points immediately below and above only the matching service threshold', () => {
    const result = planRateSamples({
      warehouses: [warehouse],
      orderGroups: [
        {
          warehouseId: 'wh-1',
          destinationProvinceCode: 'P1',
          destinationWardCode: 'W1',
          originZone: 'NORTH',
          destinationZone: 'NORTH',
          weightG: 1_000,
          codValueVnd: 0,
          orderCount: 4,
        },
      ],
      services,
      thresholds: [{ serviceId: 'svc-a', weightG: 3_000 }],
      config,
    });

    expect(
      result
        .filter((sample) => sample.carrierId === 'carrier-a')
        .map((sample) => sample.weightG),
    ).toContain(2_999);
    expect(
      result
        .filter((sample) => sample.carrierId === 'carrier-a')
        .map((sample) => sample.weightG),
    ).toContain(3_001);
    expect(
      result
        .filter((sample) => sample.carrierId === 'carrier-b')
        .map((sample) => sample.weightG),
    ).not.toContain(2_999);
    expect(
      result
        .filter((sample) => sample.carrierId === 'carrier-b')
        .map((sample) => sample.weightG),
    ).not.toContain(3_001);
    expect(
      result.find(
        (sample) =>
          sample.carrierId === 'carrier-a' && sample.weightG === 1_000,
      )?.sampleGroupId,
    ).toBe(
      result.find(
        (sample) =>
          sample.carrierId === 'carrier-b' && sample.weightG === 1_000,
      )?.sampleGroupId,
    );
  });
});

describe('representativeRoutes', () => {
  const zones = [
    {
      carrierId: 'ghtk',
      fromProvince: '01',
      toProvince: '01',
      zone: 'NOI_TINH',
    },
    {
      carrierId: 'ghtk',
      fromProvince: '01',
      toProvince: '31',
      zone: 'CUNG_MIEN',
    },
    {
      carrierId: 'ghtk',
      fromProvince: '01',
      toProvince: '22',
      zone: 'CUNG_MIEN',
    },
    {
      carrierId: 'ghtk',
      fromProvince: '01',
      toProvince: '37',
      zone: 'CUNG_MIEN',
    },
    {
      carrierId: 'ghtk',
      fromProvince: '01',
      toProvince: '79',
      zone: 'DAC_BIET',
    },
    {
      carrierId: 'ghtk',
      fromProvince: '79',
      toProvince: '01',
      zone: 'DAC_BIET',
    },
  ];
  const routes = representativeRoutes({
    zones,
    originRegion: new Map([['01', 'NORTH']]),
  });
  const key = (route: SampleDefaultRoute) =>
    `${route.destinationProvinceCode}|${route.receiverArea}`;

  it('samples the lowest and highest province of each zone plus one commune', () => {
    expect(
      routes.filter((route) => route.destinationZone === 'CUNG_MIEN').map(key),
    ).toEqual(['22|WARD', '37|WARD', '22|COMMUNE']);
  });

  it('always samples the warehouse province and every zone of the carrier', () => {
    expect(routes.map(key)).toEqual(
      expect.arrayContaining([
        '01|WARD',
        '01|COMMUNE',
        '79|WARD',
        '79|COMMUNE',
      ]),
    );
  });

  it('ignores zones whose origin has no warehouse', () => {
    expect(routes.every((route) => route.originProvinceCode === '01')).toBe(
      true,
    );
  });
});

describe('planRateSamples with history and zone routes', () => {
  it('keeps configured zone routes when the warehouse also has order history', () => {
    const result = planRateSamples({
      warehouses: [warehouse],
      destinationPoints: [
        { provinceCode: 'P3', divisionCode: 'W3', receiverArea: 'COMMUNE' },
      ],
      orderGroups: [
        {
          warehouseId: 'wh-1',
          destinationProvinceCode: 'P2',
          destinationWardCode: 'W2',
          originZone: 'NORTH',
          destinationZone: 'CENTRAL',
          weightG: 1_000,
          codValueVnd: 0,
          orderCount: 5,
        },
      ],
      services: [services[0]!],
      thresholds: [],
      config: {
        ...config,
        fallbackWeightPointsG: [500],
        defaultRoutes: [
          {
            originProvinceCode: 'P1',
            destinationProvinceCode: 'P3',
            originZone: 'NORTH',
            destinationZone: 'SOUTH',
            receiverArea: 'COMMUNE',
          },
        ],
      },
    });

    expect(
      result.map((sample) => [
        sample.destinationDivisionCode,
        sample.receiverArea,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['W2', 'WARD'],
        ['W3', 'COMMUNE'],
      ]),
    );
  });
});
