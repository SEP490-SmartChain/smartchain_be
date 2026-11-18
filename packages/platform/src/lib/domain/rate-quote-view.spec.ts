import { buildQuoteRows, type QuoteScenarioInfo } from './rate-quote-view';

const scenario = (
  id: string,
  overrides: Partial<QuoteScenarioInfo> = {},
): QuoteScenarioInfo => ({
  id,
  originWarehouseId: 'wh-hn',
  destinationDivisionCode: '10507',
  weightG: 1000,
  isCod: false,
  ...overrides,
});
const names = new Map([['10507', 'Hải Phòng']]);
const quote = (scenarioId: string, serviceId: string, priceVnd: number) => ({
  scenarioId,
  serviceId,
  priceVnd,
  deliveryDays: null,
  deliverable: true,
});

describe('buildQuoteRows', () => {
  it('preserves the carrier arrival timestamp without reconstructing it from a rounded duration', () => {
    const expectedDeliveryAt = '2026-11-24T05:00:00.000Z';
    const [row] = buildQuoteRows(
      [{ ...quote('a', 'ghtk', 20000), expectedDeliveryAt }],
      new Map(),
      [scenario('a')],
      names,
    );
    expect(row?.quotes[0]?.expectedDeliveryAt).toBe(expectedDeliveryAt);
  });
  it('puts the carriers of one province and weight in the same row', () => {
    const rows = buildQuoteRows(
      [quote('a', 'ghtk', 32500), quote('b', 'ghn', 30000)],
      new Map(),
      [scenario('a'), scenario('b')],
      names,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.provinceName).toBe('Hải Phòng');
    expect(rows[0]?.quotes).toHaveLength(2);
  });

  it('reports the move against the previous collection', () => {
    const [row] = buildQuoteRows(
      [quote('a', 'ghtk', 36000)],
      new Map([['a', 30000]]),
      [scenario('a')],
      names,
    );
    expect(row?.quotes[0]).toMatchObject({
      previousPriceVnd: 30000,
      deltaPct: 20,
    });
  });

  it('reports how far the carrier quote is from the purchase card', () => {
    const [row] = buildQuoteRows(
      [{ ...quote('a', 'ghn', 53900), cardPriceVnd: 49000 }],
      new Map(),
      [scenario('a')],
      names,
    );

    expect(row?.quotes[0]).toMatchObject({
      cardPriceVnd: 49000,
      cardDeltaPct: 10,
    });
  });

  it('returns no card delta when the route has no purchase card', () => {
    const [row] = buildQuoteRows(
      [quote('a', 'ghn', 53900)],
      new Map(),
      [scenario('a')],
      names,
    );

    expect(row?.quotes[0]).toMatchObject({
      cardPriceVnd: null,
      cardDeltaPct: null,
    });
  });

  it('hides probes beside a band limit', () => {
    expect(
      buildQuoteRows(
        [quote('a', 's', 1)],
        new Map(),
        [scenario('a', { weightG: 999 })],
        names,
      ),
    ).toEqual([]);
  });

  it('keeps the same destination from two warehouses in separate rows', () => {
    const rows = buildQuoteRows(
      [quote('a', 'ghn', 30000), quote('b', 'ghn', 22000)],
      new Map(),
      [scenario('a'), scenario('b', { originWarehouseId: 'wh-dn' })],
      names,
    );
    expect(rows.map((row) => row.originWarehouseId)).toEqual([
      'wh-dn',
      'wh-hn',
    ]);
  });

  it('carries the carrier price zone into each cell', () => {
    const rows = buildQuoteRows(
      [{ ...quote('a', 'ghtk', 30000), zone: 'DAC_BIET' }],
      new Map(),
      [scenario('a')],
      names,
    );
    expect(rows[0]?.quotes[0]?.zone).toBe('DAC_BIET');
  });
});
