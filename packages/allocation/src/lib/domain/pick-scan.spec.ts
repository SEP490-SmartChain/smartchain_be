import 'reflect-metadata';
import { validatePickScan } from './pick-scan';
describe('validatePickScan', () => {
  const expected = { bin: 'A-01', sku: 'RICE', lot: 'LOT-1', remaining: 2 };
  const scan = { binScan: 'A-01', skuScan: 'RICE', lotScan: 'LOT-1', qty: 1 };
  it.each([
    ['binScan', 'B-02', 'WRONG_BIN'],
    ['skuScan', 'TEA', 'WRONG_SKU'],
    ['lotScan', 'LOT-2', 'WRONG_LOT'],
    ['qty', 3, 'OVER_PICK'],
  ])('blocks %s mismatch with an actionable code', (key, value, code) => {
    expect(() =>
      validatePickScan(expected, { ...scan, [String(key)]: value }),
    ).toThrow(
      expect.objectContaining({
        code: `PICK.${code}`,
        category: 'BUSINESS_RULE',
      }),
    );
  });
  it('accepts an exact partial physical pick', () =>
    expect(() => validatePickScan(expected, scan)).not.toThrow());
});
