import 'reflect-metadata';
import { validatePickScan } from './pick-scan';
describe('validatePickScan', () => {
  const expected = {
    bin: 'A-01',
    sku: 'RICE',
    lot: 'LOT-1',
    remaining: 2,
    isLotImplied: false,
  };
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

  describe('lot scan', () => {
    it('accepts an omitted lot when the bin implies it', () => {
      expect(() =>
        validatePickScan(
          { ...expected, isLotImplied: true },
          { ...scan, lotScan: undefined },
        ),
      ).not.toThrow();
    });

    it.each([undefined, '', '   '])(
      'rejects with PICK.LOT_SCAN_REQUIRED when the lot is omitted (%p) and not implied',
      (lotScan) => {
        expect(() => validatePickScan(expected, { ...scan, lotScan })).toThrow(
          expect.objectContaining({
            code: 'PICK.LOT_SCAN_REQUIRED',
            category: 'VALIDATION',
          }),
        );
      },
    );

    it('still rejects a wrong lot that was scanned even when the lot is implied', () => {
      expect(() =>
        validatePickScan(
          { ...expected, isLotImplied: true },
          { ...scan, lotScan: 'LOT-2' },
        ),
      ).toThrow(expect.objectContaining({ code: 'PICK.WRONG_LOT' }));
    });
  });
});
