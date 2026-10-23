import { Prisma } from '@prisma/client';

import {
  allocationState,
  canonicalJson,
  dueOn,
  nextCycleDate,
  planChangeEffectiveAt,
  vnd,
} from './commercial.rules';

describe('commercial money and activation projection', () => {
  it('preserves the logical snapshot hash after JSONB reorders nested object keys', () => {
    expect(
      canonicalJson({ b: { price: '4000000', plan: 'BASIC' }, a: ['x', 'y'] }),
    ).toBe(
      canonicalJson({ a: ['x', 'y'], b: { plan: 'BASIC', price: '4000000' } }),
    );
    expect(canonicalJson({ a: ['y', 'x'] })).not.toBe(
      canonicalJson({ a: ['x', 'y'] }),
    );
  });
  it('preserves integer VND beyond JavaScript safe-integer range', () => {
    expect(vnd('9007199254740993').toFixed(0)).toBe('9007199254740993');
  });
  it.each(['-1', '1.5', '1e6', '01', '100000000000000000000'])(
    'rejects invalid amount %s',
    (value) => {
      expect(() => vnd(value)).toThrow(
        expect.objectContaining({ code: 'COMMERCIAL.INVALID_AMOUNT' }),
      );
    },
  );
  it('keeps a partial receipt unpaid until each obligation is satisfied', () => {
    const deadline = new Date('2026-10-19T00:00:00Z');
    const now = new Date('2026-10-19T23:59:59Z');
    expect(
      allocationState(
        new Prisma.Decimal('3000000'),
        new Prisma.Decimal('0'),
        deadline,
        now,
      ),
    ).toBe('UNPAID');
    expect(
      allocationState(
        new Prisma.Decimal('3000000'),
        new Prisma.Decimal('2999999'),
        deadline,
        now,
      ),
    ).toBe('PARTIAL');
    expect(
      allocationState(
        new Prisma.Decimal('3000000'),
        new Prisma.Decimal('3000000'),
        deadline,
        now,
      ),
    ).toBe('PAID');
    expect(
      allocationState(
        new Prisma.Decimal('3000000'),
        new Prisma.Decimal('2999999'),
        deadline,
        new Date('2026-10-20T00:00:00Z'),
      ),
    ).toBe('EXPIRED');
  });
  it('uses UTC date-only seven-day due dates and the next monthly cycle', () => {
    expect(dueOn(new Date('2026-12-29T23:00:00Z')).toISOString()).toBe(
      '2027-01-05T00:00:00.000Z',
    );
    expect(nextCycleDate(new Date('2026-12-29T23:00:00Z')).toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
  });
  it('chooses the next cycle by Vietnam date and applies at its local midnight', () => {
    expect(nextCycleDate(new Date('2026-09-30T16:59:59Z')).toISOString()).toBe(
      '2026-10-01T00:00:00.000Z',
    );
    expect(nextCycleDate(new Date('2026-09-30T17:00:00Z')).toISOString()).toBe(
      '2026-11-01T00:00:00.000Z',
    );
    expect(planChangeEffectiveAt(new Date('2026-10-01')).toISOString()).toBe(
      '2026-09-30T17:00:00.000Z',
    );
  });
});
