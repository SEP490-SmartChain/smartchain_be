import { payoutWeek } from './payout-calendar';

describe('payoutWeek', () => {
  it('uses Monday 06:00 and closes review at Wednesday 00:00 in Vietnam', () => {
    expect(payoutWeek(new Date('2026-11-02T06:00:00+07:00'))).toEqual({
      weekKey: '2026-11-02',
      periodStart: new Date('2026-10-26'),
      periodEnd: new Date('2026-11-02'),
      cutoffAt: new Date('2026-11-01T23:00:00Z'),
      reconDeadlineAt: new Date('2026-11-01T16:59:59.999Z'),
      paymentDeadlineAt: new Date('2026-11-08T23:00:00Z'),
      reviewDeadlineAt: new Date('2026-11-03T17:00:00Z'),
    });
  });
  it('does not create the next week before its cutoff', () => {
    expect(payoutWeek(new Date('2026-11-02T05:59:59+07:00')).weekKey).toBe(
      '2026-10-26',
    );
  });
  it('retains the original cutoff when the scheduler catches up later', () => {
    expect(payoutWeek(new Date('2026-11-05T12:00:00+07:00')).cutoffAt).toEqual(
      new Date('2026-11-02T06:00:00+07:00'),
    );
  });
});
