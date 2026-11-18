import { orderQuotesByRule, rankCarrierQuotes } from './carrier-quote-ranking';

describe('orderQuotesByRule', () => {
  const ruleQuote = (
    serviceId: string,
    carrierId: string,
    priceVnd: number,
  ) => ({
    serviceId,
    carrierId,
    priceVnd,
    deliveryDays: 2,
  });

  it('returns quotes in the rule order and skips services without a valid price', () => {
    const quotes = [
      ruleQuote('ghn-std', 'ghn', 20000),
      ruleQuote('ghtk-road', 'ghtk', 0),
      ruleQuote('vtp-std', 'vtp', 25000),
    ];

    expect(
      orderQuotesByRule(
        quotes,
        ['ghtk-road', 'vtp-std', 'ghn-std'],
        (q) => q.serviceId,
      ).map((q) => q.carrierId),
    ).toEqual(['vtp', 'ghn']);
  });

  it('keeps only the first listed service of a carrier', () => {
    const quotes = [
      ruleQuote('ghn-fast', 'ghn', 40000),
      ruleQuote('ghn-std', 'ghn', 20000),
    ];

    expect(
      orderQuotesByRule(
        quotes,
        ['ghn-fast', 'ghn-std'],
        (q) => q.serviceId,
      ).map((q) => q.serviceId),
    ).toEqual(['ghn-fast']);
  });
});

const quote = (
  carrierId: string,
  priceVnd: number,
  deliveryDays: number | null,
) => ({ carrierId, priceVnd, deliveryDays });

describe('rankCarrierQuotes', () => {
  it('returns the cheapest quote first for ECONOMY and keeps one quote per carrier', () => {
    const ranked = rankCarrierQuotes(
      [quote('ghn', 32000, 2), quote('ghtk', 28000, 4), quote('ghn', 30000, 3)],
      'ECONOMY',
    );

    expect(ranked).toEqual([quote('ghtk', 28000, 4), quote('ghn', 30000, 3)]);
  });

  it('returns the fastest quote first for EXPRESS and breaks ties by price', () => {
    const ranked = rankCarrierQuotes(
      [quote('ghtk', 28000, 3), quote('ghn', 40000, 1), quote('vt', 35000, 1)],
      'EXPRESS',
    );

    expect(ranked.map((row) => row.carrierId)).toEqual(['vt', 'ghn', 'ghtk']);
  });

  it('drops quotes without a delivery estimate for EXPRESS but keeps them for ECONOMY', () => {
    const quotes = [quote('ghn', 30000, null), quote('ghtk', 31000, 2)];

    expect(
      rankCarrierQuotes(quotes, 'EXPRESS').map((row) => row.carrierId),
    ).toEqual(['ghtk']);
    expect(
      rankCarrierQuotes(quotes, 'ECONOMY').map((row) => row.carrierId),
    ).toEqual(['ghn', 'ghtk']);
  });

  it('ignores negative or non-integer prices', () => {
    expect(
      rankCarrierQuotes(
        [quote('ghn', -1, 1), quote('ghtk', 1.5, 1)],
        'ECONOMY',
      ),
    ).toEqual([]);
  });

  it('ignores a 0 VND quote so it cannot win ECONOMY and bill the seller nothing', () => {
    expect(
      rankCarrierQuotes(
        [quote('ghn', 0, 1), quote('ghtk', 30000, 2)],
        'ECONOMY',
      ).map((q) => q.carrierId),
    ).toEqual(['ghtk']);
  });
});

it('selects the balanced middle quote with known ETA and retains ranked failover', () => {
  const quotes = [
    { carrierId: 'cheap', priceVnd: 20000, deliveryDays: 10 },
    { carrierId: 'middle', priceVnd: 25000, deliveryDays: 3 },
    { carrierId: 'fast', priceVnd: 60000, deliveryDays: 1 },
    { carrierId: 'unknown', priceVnd: 1, deliveryDays: null },
  ];
  expect(
    rankCarrierQuotes(quotes, 'BALANCED').map((quote) => quote.carrierId),
  ).toEqual(['middle', 'cheap', 'fast']);
});
