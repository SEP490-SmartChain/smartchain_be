import {
  matchesReturnStockScan,
  type ReturnStockScanTarget,
} from './return-stock-scan';

function target(
  overrides: Partial<ReturnStockScanTarget> = {},
): ReturnStockScanTarget {
  return {
    binCode: 'DEMO-STO-01',
    binBarcode: 'BIN-0001',
    sku: 'SELLER-SKU-1',
    productBarcode: '8934567890123',
    lotCode: 'RCV-LOT-1',
    ...overrides,
  };
}

describe('matchesReturnStockScan', () => {
  it('returns true when only the destination bin code is scanned', () => {
    expect(matchesReturnStockScan({ binScan: 'DEMO-STO-01' }, target())).toBe(
      true,
    );
  });

  it('returns true when the destination bin barcode is scanned', () => {
    expect(matchesReturnStockScan({ binScan: 'BIN-0001' }, target())).toBe(
      true,
    );
  });

  it('returns false when the bin scan does not match the chosen bin', () => {
    expect(matchesReturnStockScan({ binScan: 'DEMO-STO-02' }, target())).toBe(
      false,
    );
  });

  it('returns false when the bin has no barcode and the scan is not its code', () => {
    expect(
      matchesReturnStockScan(
        { binScan: 'BIN-0001' },
        target({ binBarcode: null }),
      ),
    ).toBe(false);
  });

  it('returns true when the product scan is the seller SKU', () => {
    expect(
      matchesReturnStockScan(
        { binScan: 'DEMO-STO-01', skuScan: 'SELLER-SKU-1' },
        target(),
      ),
    ).toBe(true);
  });

  it('returns true when the product scan is the packaging barcode', () => {
    expect(
      matchesReturnStockScan(
        { binScan: 'DEMO-STO-01', skuScan: '8934567890123' },
        target(),
      ),
    ).toBe(true);
  });

  it('returns false when a provided product scan matches neither SKU nor barcode', () => {
    expect(
      matchesReturnStockScan(
        { binScan: 'DEMO-STO-01', skuScan: 'OTHER' },
        target(),
      ),
    ).toBe(false);
  });

  it('returns false when the product has no barcode and the scan is not the SKU', () => {
    expect(
      matchesReturnStockScan(
        { binScan: 'DEMO-STO-01', skuScan: '8934567890123' },
        target({ productBarcode: null }),
      ),
    ).toBe(false);
  });

  it('returns true when a provided lot scan is the original lot', () => {
    expect(
      matchesReturnStockScan(
        { binScan: 'DEMO-STO-01', lotScan: 'RCV-LOT-1' },
        target(),
      ),
    ).toBe(true);
  });

  it('returns false when a provided lot scan is not the original lot', () => {
    expect(
      matchesReturnStockScan(
        { binScan: 'DEMO-STO-01', lotScan: 'RCV-LOT-2' },
        target(),
      ),
    ).toBe(false);
  });
});
