import { priceRoutes, type PricingService } from './rate-card-pricing';

const ghn: PricingService = {
  id: 'svc-ghn',
  name: 'GHN giao chuẩn',
  carrierId: 'ghn',
};
const vtp: PricingService = {
  id: 'svc-vtp',
  name: 'Viettel Post giao chuẩn',
  carrierId: 'vtp',
};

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
    warehouseProvince: new Map([['wh-hn', '01']]),
    provinceByWard: new Map([['ward-dn', '48']]),
    ...overrides,
  };
}

describe('priceRoutes', () => {
  it.each([0, -1, 1.5, Number.NaN])(
    'excludes the invalid API price %s from proposal inputs',
    (priceVnd) => {
      const input = pricingInput();
      input.apiQuotes = input.apiQuotes.map((quote) => ({
        ...quote,
        priceVnd,
      }));

      const result = priceRoutes(input);

      expect(result.rows).toEqual([]);
      expect(result.servicesWithoutPrice).toContain(ghn.name);
    },
  );
  it('uses the API price and excludes a service without an API quote', () => {
    const result = priceRoutes(pricingInput());

    expect(result.rows).toEqual([
      expect.objectContaining({ serviceId: ghn.id, priceVnd: 86_900 }),
    ]);
    expect(result.servicesWithoutPrice).toEqual([vtp.name]);
  });

  it('uses the API price without a manual rate card', () => {
    const result = priceRoutes(pricingInput());

    expect(result.rows).toEqual([
      expect.objectContaining({
        serviceId: ghn.id,
        priceVnd: 86_900,
        deliveryDays: 2.5,
      }),
    ]);
    expect(result.servicesWithoutPrice).toEqual([vtp.name]);
  });

  it('excludes an API response without a price instead of inventing a fallback', () => {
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

    expect(result.rows).toEqual([]);
    expect(result.servicesWithoutPrice).toEqual([ghn.name, vtp.name].sort());
  });

  it('keeps a missing API delivery time unavailable for time-based selection', () => {
    const input = pricingInput();
    input.apiQuotes = input.apiQuotes.map((quote) => ({
      ...quote,
      deliveryDays: null,
    }));

    expect(priceRoutes(input).rows[0]?.deliveryDays).toBeNull();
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
    const result = priceRoutes(pricingInput());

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

    expect(result.rows).toHaveLength(1);
  });

  it('skips a route whose origin warehouse or destination province is unknown', () => {
    const result = priceRoutes(pricingInput({ warehouseProvince: new Map() }));

    expect(result.rows).toEqual([]);
  });
});
