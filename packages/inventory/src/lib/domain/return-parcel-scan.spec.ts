import {
  extractGhtkOrderNumber,
  matchesReturnParcelScan,
  normalizeReturnParcelScan,
  type ReturnParcelScanTarget,
} from './return-parcel-scan';

const RETURN_ID = 'b12147d3-df2e-495f-b409-465676eb95a9';
const OTHER_RETURN_ID = 'c23258e4-ef3f-4a60-9510-576787fc06ba';

function target(
  overrides: Partial<ReturnParcelScanTarget> = {},
): ReturnParcelScanTarget {
  return {
    returnOrderId: RETURN_ID,
    reverseTrackingNumbers: ['S22439161.BO.1250057842'],
    originalTrackingNumber: 'S22439161.MN1.B12-03.9988776655',
    isFailedDelivery: false,
    ...overrides,
  };
}

describe('normalizeReturnParcelScan', () => {
  it('strips control and zero-width characters and trims whitespace', () => {
    expect(
      normalizeReturnParcelScan(' \r\n\t\u200B1250057842\uFEFF\u007F '),
    ).toBe('1250057842');
  });
});

describe('extractGhtkOrderNumber', () => {
  it('extracts order number from standard and multi-segment GHTK waybills', () => {
    expect(extractGhtkOrderNumber('S22439161.BO.1250057842')).toBe(
      '1250057842',
    );
    expect(extractGhtkOrderNumber('s22439161.mn1.b12-03.1250057842')).toBe(
      '1250057842',
    );
  });

  it('returns null for non-GHTK or partial waybills', () => {
    expect(extractGhtkOrderNumber('GHN.BO.1250057842')).toBeNull();
    expect(extractGhtkOrderNumber('TRACK-1250057842')).toBeNull();
    expect(extractGhtkOrderNumber('S22439161.1250057842')).toBeNull();
    expect(extractGhtkOrderNumber('S12345.123.1250057842')).toBeNull();
    expect(extractGhtkOrderNumber('S22439161.BO.12345')).toBeNull();
  });
});

describe('matchesReturnParcelScan', () => {
  it('accepts full reverseTrackingNumber case-insensitively and with control whitespace', () => {
    expect(matchesReturnParcelScan('S22439161.BO.1250057842', target())).toBe(
      true,
    );
    expect(
      matchesReturnParcelScan(' \r\ns22439161.bo.1250057842\t ', target()),
    ).toBe(true);
  });

  it('accepts GHTK order number for standard and multi-segment GHTK reverse tracking', () => {
    expect(matchesReturnParcelScan('1250057842', target())).toBe(true);
    expect(
      matchesReturnParcelScan(
        '1250057842',
        target({
          reverseTrackingNumbers: ['s22439161.mn1.b12-03.1250057842'],
        }),
      ),
    ).toBe(true);
  });

  it('accepts orca-r-<returnOrderId> in lowercase or uppercase', () => {
    expect(matchesReturnParcelScan(`orca-r-${RETURN_ID}`, target())).toBe(true);
    expect(
      matchesReturnParcelScan(`ORCA-R-${RETURN_ID.toUpperCase()}`, target()),
    ).toBe(true);
  });

  it('accepts returnOrderId in lowercase or uppercase', () => {
    expect(matchesReturnParcelScan(RETURN_ID, target())).toBe(true);
    expect(matchesReturnParcelScan(RETURN_ID.toUpperCase(), target())).toBe(
      true,
    );
  });

  it('accepts outbound originalTrackingNumber and its GHTK order number only for FAILED_DELIVERY', () => {
    const failedTarget = target({ isFailedDelivery: true });
    expect(
      matchesReturnParcelScan('S22439161.MN1.B12-03.9988776655', failedTarget),
    ).toBe(true);
    expect(matchesReturnParcelScan('9988776655', failedTarget)).toBe(true);

    expect(
      matchesReturnParcelScan('S22439161.MN1.B12-03.9988776655', target()),
    ).toBe(false);
    expect(matchesReturnParcelScan('9988776655', target())).toBe(false);
  });

  it('rejects partial GHTK segments', () => {
    expect(matchesReturnParcelScan('S22439161', target())).toBe(false);
    expect(matchesReturnParcelScan('BO.1250057842', target())).toBe(false);
    expect(matchesReturnParcelScan('250057842', target())).toBe(false);
  });

  it('rejects trailing digits of non-GHTK tracking numbers', () => {
    for (const nonGhtk of [
      'GHN.BO.1250057842',
      'TRACK-1250057842',
      'S22439161.1250057842',
      'S12345.123.1250057842',
      'S22439161.BO.12345',
    ]) {
      expect(
        matchesReturnParcelScan(
          '1250057842',
          target({ reverseTrackingNumbers: [nonGhtk] }),
        ),
      ).toBe(false);
      expect(
        matchesReturnParcelScan(
          '12345',
          target({ reverseTrackingNumbers: [nonGhtk] }),
        ),
      ).toBe(false);
    }
  });

  it('rejects identifiers belonging to another return order', () => {
    expect(matchesReturnParcelScan(OTHER_RETURN_ID, target())).toBe(false);
    expect(matchesReturnParcelScan(`orca-r-${OTHER_RETURN_ID}`, target())).toBe(
      false,
    );
    expect(matchesReturnParcelScan('9999999999', target())).toBe(false);
  });

  it('rejects empty, whitespace-only, or control-only scans', () => {
    expect(matchesReturnParcelScan('', target())).toBe(false);
    expect(matchesReturnParcelScan('   ', target())).toBe(false);
    expect(matchesReturnParcelScan('\r\n\t\u200B', target())).toBe(false);
  });

  it('rejects off-by-one GHTK numbers, non-GHTK GHN suffixes, and empty waybill lists', () => {
    expect(matchesReturnParcelScan('1250057843', target())).toBe(false);

    const ghn = target({ reverseTrackingNumbers: ['LBK7XN.12345'] });
    expect(matchesReturnParcelScan('12345', ghn)).toBe(false);
    expect(matchesReturnParcelScan('LBK7XN.12345', ghn)).toBe(true);

    expect(
      matchesReturnParcelScan(
        '1250057842',
        target({ reverseTrackingNumbers: [] }),
      ),
    ).toBe(false);
  });
});
