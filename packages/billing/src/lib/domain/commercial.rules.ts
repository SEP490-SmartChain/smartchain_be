import { createHash } from 'node:crypto';

import { Prisma } from '@prisma/client';

import { commercialError } from './commercial.errors';

export const DEFAULT_CREDIT_LIMIT_VND = '5000000';
export const DEFAULT_DEPOSIT_VND = '3000000';
export const ONBOARDING_DUE_DAYS = 7;
export const ONBOARDING_PERIOD = 'INITIAL';
export const SIGNING_STATES = [
  'PREPARING',
  'IN_PROGRESS',
  'COMPLETED',
  'DECLINED',
  'EXPIRED',
  'CANCELLED',
  'UNKNOWN',
  'FAILED',
] as const;
export type SigningState = (typeof SIGNING_STATES)[number];

export function vnd(value: string): Prisma.Decimal {
  if (!/^(0|[1-9]\d{0,19})$/.test(value)) {
    throw commercialError(
      'INVALID_AMOUNT',
      'VND must be a nonnegative decimal integer with at most 20 digits.',
      'VALIDATION',
    );
  }
  return new Prisma.Decimal(value);
}

export function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

/** PostgreSQL JSONB can reorder object properties; hash logical content, not insertion order. */
export function canonicalJson(value: Prisma.JsonValue | object): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  return `{${Object.entries(value)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(',')}}`;
}

export function dueOn(issuedAt: Date): Date {
  // UTC date-only deadline; display cutoff is explicitly documented in SS-990.
  return new Date(
    Date.UTC(
      issuedAt.getUTCFullYear(),
      issuedAt.getUTCMonth(),
      issuedAt.getUTCDate() + ONBOARDING_DUE_DAYS,
    ),
  );
}

export function nextCycleDate(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

export function allocationState(
  required: Prisma.Decimal,
  paid: Prisma.Decimal,
  expiresOn: Date,
  now: Date,
): 'UNPAID' | 'PARTIAL' | 'PAID' | 'EXPIRED' {
  if (paid.greaterThanOrEqualTo(required)) return 'PAID';
  if (now >= new Date(expiresOn.getTime() + 86400000)) return 'EXPIRED';
  return paid.greaterThan(0) ? 'PARTIAL' : 'UNPAID';
}
