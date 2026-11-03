import 'reflect-metadata';
import { businessDate, expiryLevel } from './expiry-level';

const base = {
  currentStatus: 'SELLABLE' as const,
  trackExpiry: true,
  businessDate: '2026-10-13',
  minOutboundDays: 30,
  warningDays: 45,
};
describe('expiryLevel', () => {
  it.each([
    ['2026-10-12', 'EXPIRED'],
    ['2026-10-13', 'EXPIRED'],
    ['2026-10-14', 'NEAR_EXPIRY_LOCKED'],
    ['2026-11-11', 'NEAR_EXPIRY_LOCKED'],
    ['2026-11-12', 'NEAR_EXPIRY'],
    ['2026-11-27', 'NEAR_EXPIRY'],
    ['2026-11-28', 'SELLABLE'],
  ])('classifies %s using calendar boundaries as %s', (expiresOn, status) => {
    expect(expiryLevel({ ...base, expiresOn }).status).toBe(status);
  });
  it('blocks expiry today even with a zero minimum and keeps a valid warning saleable', () => {
    expect(
      expiryLevel({ ...base, expiresOn: base.businessDate, minOutboundDays: 0 })
        .isBlocked,
    ).toBe(true);
    expect(expiryLevel({ ...base, expiresOn: '2026-11-12' })).toMatchObject({
      isBlocked: false,
      shouldAlert: true,
    });
  });
  it.each(['QUARANTINE', 'RECALLED'] as const)(
    'preserves %s without generating an expiry decision',
    (currentStatus) => {
      expect(
        expiryLevel({ ...base, currentStatus, expiresOn: '2027-01-01' }),
      ).toMatchObject({ status: currentStatus, shouldAlert: false });
    },
  );
  it('locks missing expiry but keeps non-expiry stock out of expiry alerts', () => {
    expect(expiryLevel({ ...base, expiresOn: null }).isBlocked).toBe(true);
    expect(
      expiryLevel({ ...base, trackExpiry: false, expiresOn: null }).shouldAlert,
    ).toBe(false);
  });
  it('uses the configured calendar at the UTC day boundary', () => {
    expect(businessDate(new Date('2026-10-12T17:10:00Z'))).toBe('2026-10-13');
    expect(businessDate(new Date('2026-10-12T16:59:59Z'))).toBe('2026-10-12');
  });
});
