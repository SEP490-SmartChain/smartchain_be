import { reportRange } from './report-range';
const now = new Date('2026-10-21T18:00:00Z');
describe('Vietnam report periods', () => {
  it('includes both business dates with an exclusive UTC end', () => {
    const range = reportRange({ from: '2026-10-21', to: '2026-10-22' }, now);
    expect(range.start.toISOString()).toBe('2026-10-20T17:00:00.000Z');
    expect(range.end.toISOString()).toBe('2026-10-22T17:00:00.000Z');
  });
  it('defaults to 30 Vietnam dates, including today after UTC midnight offset', () => {
    expect(reportRange({}, now)).toMatchObject({
      from: '2026-09-23',
      to: '2026-10-22',
    });
  });
  it.each([
    { to: 'broken' },
    { to: '2026-00-10' },
    { from: '2026-02-30', to: '2026-03-01' },
    { from: '2026-10-23', to: '2026-10-22' },
    { from: '2026-01-01', to: '2026-10-22' },
  ])('rejects invalid, reversed or excessive windows: %j', (query) => {
    expect(() => reportRange(query, now)).toThrow(
      expect.objectContaining({ code: 'PLATFORM.REPORT_RANGE_INVALID' }),
    );
  });
});
