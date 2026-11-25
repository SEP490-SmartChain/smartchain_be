import { billingDate } from './billing-calendar';

export interface PayoutWeek {
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly cutoffAt: Date;
  readonly reconDeadlineAt: Date;
  readonly paymentDeadlineAt: Date;
  /** Exclusive end of Tuesday's review window (Wednesday 00:00 business time). */
  readonly reviewDeadlineAt: Date;
  readonly weekKey: string;
}

/** Monday 06:00 business cutoff; a delayed run cannot include later postings. */
export function payoutWeek(now: Date): PayoutWeek {
  const date = new Date(`${billingDate(now)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  let monday = date.toISOString().slice(0, 10);
  let cutoffAt = new Date(`${monday}T06:00:00+07:00`);
  if (now < cutoffAt) {
    date.setUTCDate(date.getUTCDate() - 7);
    monday = date.toISOString().slice(0, 10);
    cutoffAt = new Date(`${monday}T06:00:00+07:00`);
  }
  const periodEnd = new Date(`${monday}T00:00:00Z`);
  const periodStart = new Date(periodEnd);
  periodStart.setUTCDate(periodStart.getUTCDate() - 7);
  const deadline = new Date(periodEnd);
  deadline.setUTCDate(deadline.getUTCDate() + 2);
  return {
    periodStart,
    periodEnd,
    cutoffAt,
    reconDeadlineAt: new Date(cutoffAt.getTime() - 6 * 60 * 60 * 1000 - 1),
    paymentDeadlineAt: new Date(cutoffAt.getTime() + 7 * 24 * 60 * 60 * 1000),
    weekKey: monday,
    reviewDeadlineAt: new Date(
      `${deadline.toISOString().slice(0, 10)}T00:00:00+07:00`,
    ),
  };
}
