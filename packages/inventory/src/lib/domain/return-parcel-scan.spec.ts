import {
  matchesReturnParcelScan,
  type ReturnParcelScanTarget,
} from './return-parcel-scan';

const RETURN_ID = 'b12147d3-df2e-495f-b409-465676eb95a9';

function target(
  overrides: Partial<ReturnParcelScanTarget> = {},
): ReturnParcelScanTarget {
  return {
    returnOrderId: RETURN_ID,
    waybills: ['S22439161.BO.1250057842'],
    ...overrides,
  };
}

describe('matchesReturnParcelScan', () => {
  it('returns true when the full GHTK waybill is scanned', () => {
    expect(matchesReturnParcelScan('S22439161.BO.1250057842', target())).toBe(
      true,
    );
  });

  it('returns true when the number encoded in the GHTK label barcode is scanned', () => {
    expect(matchesReturnParcelScan('1250057842', target())).toBe(true);
  });

  it('returns true when the bare return reference is scanned', () => {
    expect(matchesReturnParcelScan(RETURN_ID, target())).toBe(true);
  });

  it('returns true when the orca-r- customer order code from the label is scanned', () => {
    expect(matchesReturnParcelScan(`orca-r-${RETURN_ID}`, target())).toBe(true);
  });

  it('returns true when the scanner adds surrounding whitespace or changes case', () => {
    expect(
      matchesReturnParcelScan(' s22439161.bo.1250057842\r\n', target()),
    ).toBe(true);
  });

  it('returns false when the GHTK number belongs to another waybill', () => {
    expect(matchesReturnParcelScan('1250057843', target())).toBe(false);
  });

  it('returns false when only a fragment of the GHTK waybill is scanned', () => {
    expect(matchesReturnParcelScan('S22439161', target())).toBe(false);
    expect(matchesReturnParcelScan('BO.1250057842', target())).toBe(false);
  });

  it('returns false when a numeric suffix is scanned for a non-GHTK waybill', () => {
    const ghn = target({ waybills: ['LBK7XN.12345'] });

    expect(matchesReturnParcelScan('12345', ghn)).toBe(false);
    expect(matchesReturnParcelScan('LBK7XN.12345', ghn)).toBe(true);
  });

  it('returns false when the scan is blank', () => {
    expect(matchesReturnParcelScan('   ', target())).toBe(false);
  });

  it('returns false when the return has no waybill and a number is scanned', () => {
    expect(
      matchesReturnParcelScan('1250057842', target({ waybills: [] })),
    ).toBe(false);
  });
});
