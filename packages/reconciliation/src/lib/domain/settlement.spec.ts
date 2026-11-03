import 'reflect-metadata';

import {
  inspectSettlementFile,
  readSettlementChunk,
  SETTLEMENT_CSV_V1_HEADER,
  type SettlementRow,
} from './settlement-file';
import {
  buildInvalidSettlementRecord,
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

describe('inspectSettlementFile', () => {
  it('returns the data offset, non-blank row count and size without parsing rows', () => {
    const bytes = csv(
      '1,demo,GHN-a,DELIVERED,230000,19000,0,211000',
      '',
      'garbage row is counted and validated later',
      '',
    );

    expect(inspectSettlementFile(bytes)).toEqual({
      dataStartByte: SETTLEMENT_CSV_V1_HEADER.length + 2,
      totalRows: 2,
      fileBytes: bytes.length,
    });
  });

  it('accepts a UTF-8 byte order mark before the header', () => {
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      csv('1,demo,GHN-a,DELIVERED,1,0,0,1'),
    ]);

    expect(inspectSettlementFile(bytes).totalRows).toBe(1);
  });

  it.each([
    [
      'an unsupported header',
      Buffer.from('waybill,amount\r\nX,1'),
      'UNSUPPORTED_HEADER',
    ],
    ['no data rows', csv('', ''), 'NO_ROWS'],
    [
      'a header without any newline',
      Buffer.from(SETTLEMENT_CSV_V1_HEADER),
      'NO_ROWS',
    ],
    ['an empty upload', new Uint8Array(), 'FILE_SIZE'],
  ])('rejects the upload with %s', (_name, bytes, reason) => {
    expect(() => inspectSettlementFile(bytes)).toThrow(
      expect.objectContaining({
        code: 'RECONCILIATION.INVALID_SETTLEMENT_FILE',
        details: { reason },
      }),
    );
  });
});

describe('readSettlementChunk', () => {
  const body = (...rows: string[]) => Buffer.from(rows.join('\r\n'));

  it('keeps a trailing partial line for the next range unless the range ends the file', () => {
    const bytes = body('1,demo,GHN-a,DELIVERED,10,0,0,10', '1,demo,GHN-b,DELI');

    const chunk = readSettlementChunk(bytes, 7, 1000, false);

    expect(chunk.lines).toEqual([
      expect.objectContaining({
        ok: true,
        row: expect.objectContaining({ rowNumber: 7 }),
      }),
    ]);
    expect(chunk.consumedBytes).toBe(
      '1,demo,GHN-a,DELIVERED,10,0,0,10\r\n'.length,
    );
  });

  it('stops at maxRows and reports the exact bytes consumed', () => {
    const bytes = body(
      '1,demo,GHN-a,DELIVERED,10,0,0,10',
      '1,demo,GHN-b,DELIVERED,10,0,0,10',
      '1,demo,GHN-c,DELIVERED,10,0,0,10',
    );

    const chunk = readSettlementChunk(bytes, 1, 2, true);
    const rest = readSettlementChunk(
      bytes.subarray(chunk.consumedBytes),
      3,
      2,
      true,
    );

    expect(chunk.lines).toHaveLength(2);
    expect(rest.lines).toEqual([
      expect.objectContaining({
        row: expect.objectContaining({ waybill: 'GHN-c', rowNumber: 3 }),
      }),
    ]);
    expect(chunk.consumedBytes + rest.consumedBytes).toBe(bytes.length);
  });

  it('skips blank lines without consuming a row number', () => {
    const chunk = readSettlementChunk(
      body(
        '',
        '1,demo,GHN-a,DELIVERED,10,0,0,10',
        '  ',
        '1,demo,GHN-b,DELIVERED,10,0,0,10',
      ),
      1,
      10,
      true,
    );

    expect(
      chunk.lines.map((line) => (line.ok ? line.row.rowNumber : -1)),
    ).toEqual([1, 2]);
  });

  it.each([
    ['a wrong column count', '1,demo,GHN-a,DELIVERED,1,0,0', 'COLUMN_COUNT'],
    ['an unknown status', '1,demo,GHN-a,LOST,0,0,0,0', 'STATUS'],
    ['a decimal amount', '1,demo,GHN-a,DELIVERED,1.5,0,0,1.5', 'AMOUNT'],
    [
      'net that does not add up',
      '1,demo,GHN-a,DELIVERED,100,10,0,100',
      'NET_ARITHMETIC',
    ],
    ['COD on a return', '1,demo,GHN-a,RETURNED,100,10,0,90', 'RETURN_WITH_COD'],
    ['a formula-like waybill', '1,demo,=CMD(),DELIVERED,10,0,0,10', 'WAYBILL'],
    [
      'an unsupported version',
      '2,demo,GHN-a,DELIVERED,10,0,0,10',
      'FORMAT_VERSION',
    ],
  ])('returns a row error, not an exception, for %s', (_name, line, reason) => {
    const chunk = readSettlementChunk(body(line), 4, 10, true);

    expect(chunk.lines).toEqual([
      expect.objectContaining({ ok: false, rowNumber: 4, reason }),
    ]);
  });

  it('reports invalid UTF-8 and overlong lines as row errors', () => {
    const bytes = Buffer.concat([
      Buffer.from([0xff, 0xfe, 0x0a]),
      Buffer.from('x'.repeat(2000) + '\n'),
    ]);

    const chunk = readSettlementChunk(bytes, 1, 10, true);

    expect(chunk.lines.map((line) => (line.ok ? 'ok' : line.reason))).toEqual([
      'ENCODING',
      'LINE_TOO_LONG',
    ]);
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

describe('buildInvalidSettlementRecord', () => {
  it('keeps the reason and a bounded raw excerpt without any money', () => {
    const record = buildInvalidSettlementRecord({
      ok: false,
      rowNumber: 9,
      reason: 'STATUS',
      waybill: 'GHN-a',
      raw: '1,demo,GHN-a,LOST,0,0,0,0',
    });

    expect(record).toMatchObject({
      rowNumber: 9,
      matchStatus: 'INVALID',
      discrepancies: ['INVALID_ROW:STATUS'],
      collectedCodVnd: '',
      shipmentId: '',
    });
  });
});
