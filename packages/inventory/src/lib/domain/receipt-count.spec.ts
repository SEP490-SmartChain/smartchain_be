import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  countDate,
  countLotDates,
  countPayloadHash,
  type ReceiptCountInput,
} from './receipt-count';

const asn = randomUUID();
const base: ReceiptCountInput = {
  operationKey: randomUUID(),
  expectedVersion: 1,
  inboundLineId: randomUUID(),
  receivedQty: 2,
  lots: [{ lotCode: 'LOT-1', receivedQty: 2 }],
};
const expiry = { trackExpiry: true, shelfLifeDays: 100, minimumPct: 50 };

describe('SKU manufacture date requirement', () => {
  it('requires manufacture only for SKUs configured to require it', () => {
    const lot = {
      lotCode: 'PACKAGING-LOT',
      receivedQty: 1,
      expiresOn: '2027-01-01',
    };
    expect(() => countLotDates(lot, expiry, '2026-10-11')).not.toThrow();
    expect(() =>
      countLotDates(
        lot,
        { ...expiry, manufactureRequired: true },
        '2026-10-11',
      ),
    ).toThrow(expect.objectContaining({ code: 'INBOUND.COUNT_INVALID_LOT' }));
    expect(() =>
      countLotDates(
        { ...lot, manufacturedOn: '2026-10-01' },
        { ...expiry, manufactureRequired: true },
        '2026-10-11',
      ),
    ).not.toThrow();
  });
});
describe('UC-38 physical count input and BR-05/06', () => {
  it('keeps retry hash independent of receipt revision, operation key and lot order', () => {
    const input = {
      ...base,
      lots: [
        { lotCode: ' LOT-B ', receivedQty: 1 },
        { lotCode: 'LOT-A', receivedQty: 1 },
      ],
    };
    expect(countPayloadHash(asn, input)).toBe(
      countPayloadHash(asn, {
        ...input,
        expectedVersion: 2,
        operationKey: randomUUID(),
        lots: [...input.lots].reverse(),
      }),
    );
    expect(countPayloadHash(asn, input)).not.toBe(
      countPayloadHash(asn, {
        ...input,
        receivedQty: 3,
        lots: [{ lotCode: 'LOT-A', receivedQty: 3 }],
      }),
    );
  });
  it('supports explicit zero with no fabricated lot', () => {
    expect(
      countPayloadHash(asn, { ...base, receivedQty: 0, lots: [] }),
    ).toMatch(/^[a-f0-9]{64}$/);
  });
  it.each([-1, 0.5, 1_000_001, NaN, Infinity])(
    'rejects actual quantity %s',
    (receivedQty) => {
      expect(() => countPayloadHash(asn, { ...base, receivedQty })).toThrow();
    },
  );
  it.each([
    { lots: [] },
    { lots: [{ lotCode: ' ', receivedQty: 2 }] },
    {
      lots: [
        { lotCode: 'L', receivedQty: 1 },
        { lotCode: ' L ', receivedQty: 1 },
      ],
    },
    {
      lots: [
        { lotCode: 'L\n', receivedQty: 2 },
        { lotCode: 'L', receivedQty: 1 },
      ],
    },
    { lots: [{ lotCode: 'L', receivedQty: 0 }] },
    { expectedVersion: 0 },
    { expectedVersion: 2_147_483_647 },
    { inboundLineId: 'wrong' },
    { operationKey: 'wrong' },
  ])('rejects inconsistent input %j', (patch) => {
    expect(() => countPayloadHash(asn, { ...base, ...patch })).toThrow();
  });
  it.each([
    '2026-02-30',
    '2026-13-01',
    '0000-01-01',
    '2026-01-01T00:00:00Z',
    'today',
  ])('rejects non-calendar date %s', (date) => {
    expect(() => countDate(date)).toThrow();
  });
  it('accepts leap-day date without normalizing invalid dates', () =>
    expect(countDate('2028-02-29').toISOString()).toBe(
      '2028-02-29T00:00:00.000Z',
    ));
  it.each([
    ['2026-11-29', true],
    ['2026-11-30', false],
    ['2026-12-01', false],
    ['2026-10-11', true],
  ] as const)(
    'evaluates expiry %s against exact 50%% threshold',
    (expiresOn, requiresQuarantine) => {
      expect(
        countLotDates(
          { lotCode: 'L', receivedQty: 1, expiresOn },
          expiry,
          '2026-10-11',
        ).requiresQuarantine,
      ).toBe(requiresQuarantine);
    },
  );
  it('derives expiry from physical manufacturing date and configured duration', () => {
    expect(
      countLotDates(
        { lotCode: 'L', receivedQty: 1, manufacturedOn: '2026-10-01' },
        expiry,
        '2026-10-11',
      ),
    ).toMatchObject({
      expiresOn: new Date('2027-01-09T00:00:00Z'),
      requiresQuarantine: false,
    });
  });
  it.each([
    { manufacturedOn: '2026-10-12', expiresOn: '2027-01-01' },
    { manufacturedOn: '2026-10-01', expiresOn: '2026-10-01' },
    {},
  ])('rejects unverified expiry input %j', (dates) => {
    expect(() =>
      countLotDates(
        { lotCode: 'L', receivedQty: 1, ...dates },
        expiry,
        '2026-10-11',
      ),
    ).toThrow();
  });
  it('uses the configured threshold instead of a fixed percentage', () => {
    expect(
      countLotDates(
        { lotCode: 'L', receivedQty: 1, expiresOn: '2026-11-30' },
        { ...expiry, minimumPct: 60 },
        '2026-10-11',
      ).requiresQuarantine,
    ).toBe(true);
  });
  it('protects existing lot provenance and permits an exact match', () => {
    const existing = {
      manufacturedOn: null,
      expiresOn: new Date('2026-12-01'),
    };
    expect(() =>
      countLotDates(
        { lotCode: 'L', receivedQty: 1, expiresOn: '2026-12-02' },
        expiry,
        '2026-10-11',
        existing,
      ),
    ).toThrow();
    expect(
      countLotDates(
        { lotCode: 'L', receivedQty: 1, expiresOn: '2026-12-01' },
        expiry,
        '2026-10-11',
        existing,
      ).expiresOn,
    ).toEqual(existing.expiresOn);
  });
  it('requires a verifiable duration for expiry-controlled goods without SKU duration', () => {
    expect(() =>
      countLotDates(
        { lotCode: 'L', receivedQty: 1, expiresOn: '2026-12-01' },
        { ...expiry, shelfLifeDays: null },
        '2026-10-11',
      ),
    ).toThrow();
    expect(
      countLotDates(
        {
          lotCode: 'L',
          receivedQty: 1,
          manufacturedOn: '2026-09-01',
          expiresOn: '2026-12-01',
        },
        { ...expiry, shelfLifeDays: null },
        '2026-10-11',
      ).requiresQuarantine,
    ).toBe(false);
  });
});
