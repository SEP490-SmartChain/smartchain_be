import { Injectable } from '@nestjs/common';
import { ApplicationError } from '@orca/shared';

export function reportError(
  code:
    | 'REPORT_FILTER_INVALID'
    | 'REPORT_LOGS_UNAVAILABLE'
    | 'REPORT_RANGE_INVALID'
    | 'REPORT_SCOPE_DENIED'
    | 'REPORT_UNAVAILABLE',
  message: string,
  category:
    | 'VALIDATION'
    | 'AUTHORIZATION'
    | 'DEPENDENCY_UNAVAILABLE' = 'VALIDATION',
): ApplicationError {
  return new ApplicationError({
    category,
    code: `PLATFORM.${code}`,
    message,
    messageKey: `reports.${code}`,
    retryable: category === 'DEPENDENCY_UNAVAILABLE',
  });
}
@Injectable()
export class ReportClock {
  now(): Date {
    return new Date();
  }
}
export function reportRange(
  query: { from?: string; to?: string },
  now: Date,
): { from: string; to: string; start: Date; end: Date } {
  const today = new Date(now.getTime() + 7 * 3600000)
    .toISOString()
    .slice(0, 10);
  const to = query.to ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to) || Number.isNaN(Date.parse(to)))
    throw reportError(
      'REPORT_RANGE_INVALID',
      'Choose valid Vietnam business dates.',
    );
  const from =
    query.from ??
    new Date(new Date(`${to}T00:00:00Z`).getTime() - 29 * 86400000)
      .toISOString()
      .slice(0, 10);
  const valid = (value: string): boolean =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number(value.slice(0, 4)) >= 2000 &&
    Number(value.slice(0, 4)) <= 2100 &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
  if (
    !valid(from) ||
    !valid(to) ||
    from > to ||
    (Date.parse(to) - Date.parse(from)) / 86400000 >= 92
  )
    throw reportError(
      'REPORT_RANGE_INVALID',
      'Choose a valid date range of at most 92 Vietnam business days.',
    );
  return {
    from,
    to,
    start: new Date(`${from}T00:00:00+07:00`),
    end: new Date(new Date(`${to}T00:00:00+07:00`).getTime() + 86400000),
  };
}
