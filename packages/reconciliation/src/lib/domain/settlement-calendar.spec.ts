import { settlementSchedule } from './settlement-calendar';

describe('settlementSchedule', () => {
  it('assigns Sunday business uploads to the imminent Monday', () => {
    expect(
      settlementSchedule(
        new Date('2026-11-01T23:59:00+07:00'),
        null,
        new Date('2026-11-01T23:59:59.999+07:00'),
      ),
    ).toEqual({
      dueForWeek: '2026-11-02',
      reconDeadlineAt: '2026-11-01T16:59:59.999Z',
      isLate: false,
    });
  });
  it('keeps the original deadline after the batch completes late', () => {
    expect(
      settlementSchedule(
        new Date('2026-11-01T10:00:00+07:00'),
        new Date('2026-11-02T00:00:00+07:00'),
        new Date('2026-11-09T00:00:00Z'),
      ).isLate,
    ).toBe(true);
  });
  it('assigns a Monday upload to the next week across a year boundary', () => {
    expect(
      settlementSchedule(
        new Date('2026-12-28T06:00:00+07:00'),
        null,
        new Date('2026-12-28T00:00:00+07:00'),
      ).dueForWeek,
    ).toBe('2027-01-04');
  });
  it('flags a Monday pre-cutoff upload as late for the imminent statement', () => {
    expect(
      settlementSchedule(
        new Date('2026-11-02T05:59:59+07:00'),
        null,
        new Date('2026-11-02T05:59:59+07:00'),
      ),
    ).toEqual({
      dueForWeek: '2026-11-02',
      reconDeadlineAt: '2026-11-01T16:59:59.999Z',
      isLate: true,
    });
  });
});
