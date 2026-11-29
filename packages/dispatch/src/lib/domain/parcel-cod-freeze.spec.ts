import { computeParcelCod } from './parcel-cod-freeze';

describe('computeParcelCod', () => {
  it.each([
    ['120000', '20000', '140000'],
    ['80000', '12000', '92000'],
    ['0', '12000', '12000'],
    ['49999999', '1', '50000000'],
  ])('adds exact goods and freight amounts (%s + %s)', (goods, fee, cod) => {
    expect(computeParcelCod(goods, fee)).toBe(cod);
  });

  it.each([
    ['1', '-1'],
    ['0.5', '12'],
    ['50000000', '1'],
  ])('rejects unbookable amounts (%s + %s)', (goods, fee) => {
    expect(() => computeParcelCod(goods, fee)).toThrow();
  });
});
