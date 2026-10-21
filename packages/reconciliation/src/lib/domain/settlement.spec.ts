import 'reflect-metadata';

import {
  parseSettlementCsv,
  SETTLEMENT_CSV_V1_HEADER,
  type SettlementRow,
} from './settlement-file';
import {
  buildSettlementRecord,
  type ShipmentExpectation,
} from './settlement-record';

const csv = (...rows: string[]) =>
  Buffer.from([SETTLEMENT_CSV_V1_HEADER, ...rows].join('\r\n'));
const row = (overrides: Partial<SettlementRow> = {}): SettlementRow => ({
  rowNumber: 1,
  waybill: 'GHN-0123456789abcdef0123',
  status: 'DELIVERED',
  codCollectedVnd: '230000',
  shippingFeeVnd: '19000',
  returnFeeVnd: '0',
  netVnd: '211000',
  ...overrides,
});
const expectation = (
  overrides: Partial<ShipmentExpectation> = {},
): ShipmentExpectation => ({
  shipmentId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  expectedCodVnd: '230000',
  expectedPurchaseFeeVnd: '19000',
  chargeableWeightG: 500,
  matches: 1,
  ...overrides,
});

describe('parseSettlementCsv', () => {
  it('returns 1-based data rows for a valid v1 file with CRLF and trailing newline', () => {
    const rows = parseSettlementCsv(
      csv(
        '1,demo,GHN-a,DELIVERED,230000,19000,0,211000',
        '1,demo,GHN-b,RETURNED,0,19000,15000,-34000',
        '',
      ),
    );

    expect(rows).toEqual([
      expect.objectContaining({
        rowNumber: 1,
        waybill: 'GHN-a',
        netVnd: '211000',
      }),
      expect.objectContaining({
        rowNumber: 2,
        status: 'RETURNED',
        netVnd: '-34000',
      }),
    ]);
  });

  it.each([
    [
      'an unsupported header',
      Buffer.from('waybill,amount\r\nX,1'),
      'UNSUPPORTED_HEADER',
    ],
    ['no data rows', csv(), 'NO_ROWS'],
    [
      'a wrong column count',
      csv('1,demo,GHN-a,DELIVERED,1,0,0'),
      'COLUMN_COUNT',
    ],
    ['an unknown status', csv('1,demo,GHN-a,LOST,0,0,0,0'), 'STATUS'],
    ['a decimal amount', csv('1,demo,GHN-a,DELIVERED,1.5,0,0,1.5'), 'AMOUNT'],
    [
      'net that does not add up',
      csv('1,demo,GHN-a,DELIVERED,100,10,0,100'),
      'NET_ARITHMETIC',
    ],
    [
      'COD on a return',
      csv('1,demo,GHN-a,RETURNED,100,10,0,90'),
      'RETURN_WITH_COD',
    ],
    [
      'the same waybill twice',
      csv(
        '1,demo,GHN-a,DELIVERED,10,0,0,10',
        '1,demo,GHN-a,DELIVERED,10,0,0,10',
      ),
      'DUPLICATE_WAYBILL',
    ],
    [
      'a formula-like waybill',
      csv('1,demo,=CMD(),DELIVERED,10,0,0,10'),
      'WAYBILL',
    ],
  ])('rejects the whole file with %s', (_name, bytes, reason) => {
    expect(() => parseSettlementCsv(bytes)).toThrow(
      expect.objectContaining({
        code: 'RECONCILIATION.INVALID_SETTLEMENT_FILE',
        details: expect.objectContaining({ reason }),
      }),
    );
  });

  it('rejects an empty upload', () => {
    expect(() => parseSettlementCsv(new Uint8Array())).toThrow(
      expect.objectContaining({ details: { reason: 'FILE_SIZE' } }),
    );
  });
});

describe('buildSettlementRecord', () => {
  it('matches a delivered parcel whose gross COD and freight equal the frozen expectation', () => {
    const record = buildSettlementRecord(row(), expectation(), '500');

    expect(record).toMatchObject({
      matchStatus: 'AUTO_MATCHED',
      discrepancies: [],
      codDifferenceVnd: '0',
      feeDifferenceVnd: '0',
      withheldFreightVnd: '19000',
    });
  });

  it('keeps a freight difference below the tolerance as matched', () => {
    const record = buildSettlementRecord(
      row({ shippingFeeVnd: '19499', netVnd: '210501' }),
      expectation(),
      '500',
    );

    expect(record.discrepancies).toEqual([]);
  });

  it.each([
    ['19500', '210500', 'OVERCHARGED'],
    ['18500', '211500', 'UNDERCHARGED'],
  ])(
    'classifies purchase freight %s as %s at or above the tolerance',
    (fee, net, kind) => {
      const record = buildSettlementRecord(
        row({ shippingFeeVnd: fee, netVnd: net }),
        expectation(),
        '500',
      );

      expect(record.discrepancies).toEqual([kind]);
    },
  );

  it('flags a COD mismatch against the frozen expectation', () => {
    const record = buildSettlementRecord(
      row({ codCollectedVnd: '200000', netVnd: '181000' }),
      expectation(),
      '500',
    );

    expect(record.matchStatus).toBe('AUTO_MATCHED');
    expect(record.discrepancies).toContain('COD_MISMATCH');
    expect(record.codDifferenceVnd).toBe('-30000');
  });

  it('compares collected COD directly when fees exceed it (negative net)', () => {
    const record = buildSettlementRecord(
      row({ codCollectedVnd: '0', netVnd: '-19000' }),
      expectation({ expectedCodVnd: '0' }),
      '500',
    );

    expect(record).toMatchObject({
      matchStatus: 'AUTO_MATCHED',
      discrepancies: [],
    });
  });

  it.each([
    [
      expectation({ matches: 0, shipmentId: null, tenantId: null }),
      'NOT_FOUND',
    ],
    [expectation({ matches: 2 }), 'AMBIGUOUS'],
  ])('never carries COD for an unmatched row (%#)', (found, status) => {
    const record = buildSettlementRecord(row(), found, '500');

    expect(record).toMatchObject({
      matchStatus: status,
      shipmentId: '',
      tenantId: '',
    });
  });

  it('records a return without a COD comparison', () => {
    const record = buildSettlementRecord(
      row({
        status: 'RETURNED',
        codCollectedVnd: '0',
        returnFeeVnd: '15000',
        netVnd: '-34000',
      }),
      expectation({ expectedPurchaseFeeVnd: '34000' }),
      '500',
    );

    expect(record).toMatchObject({ matchStatus: 'RETURN', discrepancies: [] });
  });
});
