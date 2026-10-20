import { commercialError } from './commercial.errors';

export const BILLING_TIME_ZONE = 'Asia/Ho_Chi_Minh';

export function billingDate(now: Date): string {
  if (!Number.isFinite(now.getTime()))
    throw commercialError(
      'BILLING_DATE_INVALID',
      'A valid billing instant is required.',
      'VALIDATION',
    );
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BILLING_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function billingPeriod(month: string): { start: Date; end: Date } {
  if (
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    month < '2020-01' ||
    month > '9998-12'
  )
    throw commercialError(
      'BILLING_PERIOD_INVALID',
      'Use a calendar month YYYY-MM.',
      'VALIDATION',
    );
  const start = new Date(`${month}-01T00:00:00+07:00`);
  const next = new Date(`${month}-01T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return {
    start,
    end: new Date(`${next.toISOString().slice(0, 7)}-01T00:00:00+07:00`),
  };
}

export function billingDueOn(now: Date): Date {
  const date = new Date(`${billingDate(now)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 7);
  return date;
}

export function previousBillingMonth(now: Date): string {
  const date = new Date(`${billingDate(now).slice(0, 7)}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - 1);
  return date.toISOString().slice(0, 7);
}
