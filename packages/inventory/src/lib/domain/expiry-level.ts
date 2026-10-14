import type { LotStatus } from '@prisma/client';

import { inventoryError } from './inventory-operation.errors';

export const INVENTORY_BUSINESS_TIME_ZONE = 'Asia/Ho_Chi_Minh';

export function businessDate(
  now: Date,
  timeZone = INVENTORY_BUSINESS_TIME_ZONE,
): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (kind: string) =>
    parts.find((part) => part.type === kind)?.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}

export function remainingCalendarDays(expiresOn: string, date: string): number {
  const remaining = (Date.parse(expiresOn) - Date.parse(date)) / 86_400_000;
  if (!Number.isInteger(remaining))
    throw inventoryError(
      'INVALID_DATE',
      'Calendar dates must be valid ISO dates.',
    );
  return remaining;
}

/** Alerts never remove a quarantine/recall or make receiving stock sellable. */
export function expiryLevel(input: {
  readonly currentStatus: LotStatus;
  readonly trackExpiry: boolean;
  readonly expiresOn: string | null;
  readonly businessDate: string;
  readonly minOutboundDays: number;
  readonly warningDays: number;
}): {
  status: LotStatus;
  remainingDays: number | null;
  isBlocked: boolean;
  shouldAlert: boolean;
} {
  const days =
    input.expiresOn === null
      ? null
      : remainingCalendarDays(input.expiresOn, input.businessDate);
  if (['QUARANTINE', 'RECALLED'].includes(input.currentStatus))
    return {
      status: input.currentStatus,
      remainingDays: days,
      isBlocked: true,
      shouldAlert: false,
    };
  if (!input.trackExpiry)
    return {
      status: input.currentStatus,
      remainingDays: days,
      isBlocked: !['SELLABLE', 'NEAR_EXPIRY'].includes(input.currentStatus),
      shouldAlert: false,
    };
  const status: LotStatus =
    days === null
      ? 'NEAR_EXPIRY_LOCKED'
      : days <= 0
        ? 'EXPIRED'
        : days < input.minOutboundDays
          ? 'NEAR_EXPIRY_LOCKED'
          : days <= input.warningDays
            ? 'NEAR_EXPIRY'
            : 'SELLABLE';
  return {
    status,
    remainingDays: days,
    isBlocked: !['SELLABLE', 'NEAR_EXPIRY'].includes(status),
    shouldAlert: status !== 'SELLABLE',
  };
}
