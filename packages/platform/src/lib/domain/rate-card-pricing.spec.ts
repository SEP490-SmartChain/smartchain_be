import type { PurchaseCostCard } from '@orca/shared';

import {
  priceRoutes,
  selectPurchaseCard,
  type PurchaseCardRow,
  type PricingService,
} from './rate-card-pricing';

const ghn: PricingService = {
  id: 'svc-ghn',
  name: 'GHN giao chuẩn',
  carrierId: 'ghn',
  monthlyPurchaseVolumeCount: 0,
};
const vtp: PricingService = {
  id: 'svc-vtp',
  name: 'Viettel Post giao chuẩn',
  carrierId: 'vtp',
  monthlyPurchaseVolumeCount: 0,
};

function cardRow(overrides: Partial<PurchaseCardRow> = {}): PurchaseCardRow {
  return {
    groupId: 'card-ghn',
    version: 2,
    serviceId: ghn.id,
    zone: 'KHAC_MIEN',
    volumeTierMin: 0,
    volumeTierMax: null,
    policy: {},
    minWeightG: 0,
    maxWeightG: null,
    includedWeightG: 500,
    stepWeightG: 500,
    basePriceVnd: '29000',
    stepPriceVnd: '5000',
    ...overrides,
  };
}

/** Base price plus one step per started 500 g above the included weight. */
function fakePriceAt(card: PurchaseCostCard, weightG: number): number | null {
  const band = card.bands.find(
    (row) =>
      weightG >= row.minWeightG &&
      (row.maxWeightG === null || weightG < row.maxWeightG),
  );
  if (!band) return null;
  const steps = Math.ceil(
    Math.max(0, weightG - band.includedWeightG) / band.stepWeightG,
  );
  return Number(band.basePriceVnd) + steps * Number(band.stepPriceVnd);
}

function pricingInput(
  overrides: Partial<Parameters<typeof priceRoutes>[0]> = {},
): Parameters<typeof priceRoutes>[0] {
  return {
    routes: [
      {
        scenarioId: 'sc-ghn',
        originWarehouseId: 'wh-hn',
        destinationDivisionCode: 'ward-dn',
        weightG: 2000,
        isCod: false,
      },
    ],
    apiQuotes: [
      {
        scenarioId: 'sc-ghn',
        serviceId: ghn.id,
        deliverable: true,
        priceVnd: 86_900,
        deliveryDays: 2.5,
      },
    ],
    services: [ghn, vtp],
    zones: [
      {
        carrierId: 'ghn',
        fromProvince: '01',
        toProvince: '48',
        zone: 'KHAC_MIEN',
        etaDays: 3,
      },
      {
        carrierId: 'vtp',
        fromProvince: '01',
        toProvince: '48',
        zone: 'KHAC_MIEN',
        etaDays: 4,
      },
    ],
    cards: [
      cardRow(),
      cardRow({
        groupId: 'card-vtp',
        serviceId: vtp.id,
        basePriceVnd: '32000',
        stepPriceVnd: '3000',
      }),
    ],
    warehouseProvince: new Map([['wh-hn', '01']]),
    provinceByWard: new Map([['ward-dn', '48']]),
    priceAt: fakePriceAt,
    ...overrides,
  };
}

describe('selectPurchaseCard', () => {
  it('returns the card bands sorted by weight when one card matches service, zone and volume tier', () => {
    const rows = [
      cardRow({ minWeightG: 2000, includedWeightG: 2000 }),
      cardRow({ maxWeightG: 2000 }),
    ];

    const selected = selectPurchaseCard(rows, ghn, 'KHAC_MIEN');

    expect(selected?.groupId).toBe('card-ghn');
    expect(selected?.card.bands.map((band) => band.minWeightG)).toEqual([
      0, 2000,
    ]);
  });

  it('returns null when two cards match, because rating would refuse the ambiguity', () => {
    const rows = [cardRow(), cardRow({ groupId: 'card-ghn-2' })];

    expect(selectPurchaseCard(rows, ghn, 'KHAC_MIEN')).toBeNull();
  });

  it('returns null when the carrier volume is outside the card tier', () => {
    const rows = [cardRow({ volumeTierMin: 1000 })];

    expect(selectPurchaseCard(rows, ghn, 'KHAC_MIEN')).toBeNull();
  });
});

describe('priceRoutes', () => {
  it('uses the API price for a service the API priced and the purchase card for one it did not', () => {
    const result = priceRoutes(pricingInput());

    expect(result.rows).toEqual([
      expect.objectContaining({ serviceId: ghn.id, priceVnd: 86_900 }),
      expect.objectContaining({ serviceId: vtp.id, priceVnd: 41_000 }),
    ]);
    expect(result.servicesFromCard).toEqual([vtp.name]);
    expect(result.cardsUsed).toEqual([
      expect.objectContaining({ serviceId: vtp.id, groupId: 'card-vtp' }),
    ]);
  });

  it('uses the API price even when the service has no zone row or purchase card', () => {
    const result = priceRoutes(pricingInput({ zones: [], cards: [] }));

    expect(result.rows).toEqual([
      expect.objectContaining({
        serviceId: ghn.id,
        priceVnd: 86_900,
        deliveryDays: 2.5,
      }),
    ]);
    expect(result.servicesWithoutPrice).toEqual([]);
  });

  it('falls back to the card when the API answered without a price', () => {
    const result = priceRoutes(
      pricingInput({
        apiQuotes: [
          {
            scenarioId: 'sc-ghn',
            serviceId: ghn.id,
            deliverable: true,
            priceVnd: null,
            deliveryDays: 2.5,
          },
        ],
      }),
    );

    expect(result.rows[0]).toMatchObject({
      serviceId: ghn.id,
      priceVnd: 44_000,
    });
  });

  it('uses the API delivery time when present and the zone setting otherwise', () => {
    const result = priceRoutes(pricingInput());

    expect(result.rows.map((row) => row.deliveryDays)).toEqual([2.5, 4]);
    expect(result.servicesWithZoneEta).toEqual([vtp.name]);
  });

  it('keeps a service the API reported as not deliverable so the optimiser excludes it', () => {
    const result = priceRoutes(
      pricingInput({
        apiQuotes: [
          {
            scenarioId: 'sc-ghn',
            serviceId: ghn.id,
            deliverable: false,
            priceVnd: null,
            deliveryDays: null,
          },
        ],
      }),
    );

    expect(result.rows.find((row) => row.serviceId === ghn.id)).toMatchObject({
      deliverable: false,
    });
  });

  it('leaves out and reports a service with neither an API price nor a purchase card', () => {
    const result = priceRoutes(pricingInput({ cards: [cardRow()] }));

    expect(result.rows.map((row) => row.serviceId)).toEqual([ghn.id]);
    expect(result.servicesWithoutPrice).toEqual([vtp.name]);
  });

  it('merges the scenarios each carrier was asked under into one route', () => {
    const result = priceRoutes(
      pricingInput({
        routes: [
          ...pricingInput().routes,
          {
            scenarioId: 'sc-vtp',
            originWarehouseId: 'wh-hn',
            destinationDivisionCode: 'ward-dn',
            weightG: 2000,
            isCod: false,
          },
        ],
      }),
    );

    expect(result.rows).toHaveLength(2);
  });

  it('skips a route whose origin warehouse or destination province is unknown', () => {
    const result = priceRoutes(pricingInput({ warehouseProvince: new Map() }));

    expect(result.rows).toEqual([]);
  });
});
