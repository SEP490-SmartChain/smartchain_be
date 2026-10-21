import {
  billingDate,
  billingDueOn,
  billingPeriod,
  previousBillingMonth,
} from './billing-calendar';

describe('Billing business calendar', () => {
  it('uses the Vietnam date at a UTC month boundary', () => {
    expect(billingDate(new Date('2026-10-31T17:00:00Z'))).toBe('2026-11-01');
    expect(billingDueOn(new Date('2026-10-31T17:00:00Z')).toISOString()).toBe(
      '2026-11-08T00:00:00.000Z',
    );
  });
  it('uses a half-open business month across year and leap day boundaries', () => {
    expect(billingPeriod('2028-02')).toEqual({
      start: new Date('2028-01-31T17:00:00Z'),
      end: new Date('2028-02-29T17:00:00Z'),
    });
    expect(previousBillingMonth(new Date('2026-12-31T18:00:00Z'))).toBe(
      '2026-12',
    );
  });
  it.each(['2026-00', '2026-13', '2026-1', '2026-01-01', 'not-month'])(
    'rejects an invalid month %s',
    (month) => {
      expect(() => billingPeriod(month)).toThrow(
        expect.objectContaining({ code: 'COMMERCIAL.BILLING_PERIOD_INVALID' }),
      );
    },
  );
});
