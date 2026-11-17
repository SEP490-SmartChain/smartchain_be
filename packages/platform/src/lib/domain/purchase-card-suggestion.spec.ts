import { suggestPurchaseBands } from './purchase-card-suggestion';

/** Same arithmetic as rating: base plus one step per started step above the included weight. */
function priceAt(
  bands: ReturnType<typeof suggestPurchaseBands>,
  weightG: number,
): number {
  const band = bands.find(
    (row) =>
      weightG >= row.minWeightG &&
      (row.maxWeightG === null || weightG < row.maxWeightG),
  )!;
  const steps = Math.ceil(
    Math.max(0, weightG - band.includedWeightG) / band.stepWeightG,
  );
  return Number(band.basePriceVnd) + steps * Number(band.stepPriceVnd);
}

describe('suggestPurchaseBands', () => {
  const points = [
    { weightG: 500, priceVnd: 53_900 },
    { weightG: 1000, priceVnd: 53_900 },
    { weightG: 2000, priceVnd: 86_900 },
    { weightG: 5000, priceVnd: 185_900 },
  ];

  it('builds contiguous bands from 0 g that start at each sample weight', () => {
    expect(
      suggestPurchaseBands(points).map((band) => [
        band.minWeightG,
        band.maxWeightG,
        band.includedWeightG,
      ]),
    ).toEqual([
      [0, 1000, 500],
      [1000, 2000, 1000],
      [2000, 5000, 2000],
      [5000, null, 5000],
    ]);
  });

  it('reproduces every API price exactly at its sample weight', () => {
    const bands = suggestPurchaseBands(points);

    for (const point of points)
      expect(priceAt(bands, point.weightG)).toBe(point.priceVnd);
  });

  it('steps per 500 g between sample weights, rounded up to 100 đ, and keeps the slope above the last', () => {
    const bands = suggestPurchaseBands(points);

    expect(bands.map((band) => band.stepPriceVnd)).toEqual([
      '0',
      '16500',
      '16500',
      '16500',
    ]);
    expect(priceAt(bands, 1500)).toBe(70_400);
    expect(priceAt(bands, 5500)).toBe(202_400);
  });

  it('keeps the highest price when several routes of the zone share a weight', () => {
    const bands = suggestPurchaseBands([
      { weightG: 500, priceVnd: 30_000 },
      { weightG: 500, priceVnd: 32_000 },
    ]);

    expect(bands).toEqual([
      expect.objectContaining({ basePriceVnd: '32000', maxWeightG: null }),
    ]);
  });

  it('never suggests a negative step when a heavier sample is cheaper', () => {
    const bands = suggestPurchaseBands([
      { weightG: 500, priceVnd: 40_000 },
      { weightG: 1000, priceVnd: 35_000 },
    ]);

    expect(bands[0]?.stepPriceVnd).toBe('0');
  });

  it('returns no band without usable prices', () => {
    expect(suggestPurchaseBands([{ weightG: 0, priceVnd: 1 }])).toEqual([]);
  });
});
