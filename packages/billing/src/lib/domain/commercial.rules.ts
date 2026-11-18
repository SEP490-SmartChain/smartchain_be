import { createHash } from 'node:crypto';

import { Prisma } from '@prisma/client';

import { commercialError } from './commercial.errors';
import { billingDate } from './billing-calendar';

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

export const publishedSigningAgreement = {
  retiredAt: null,
  requiresAdminSignature: true,
} satisfies Prisma.CommercialAgreementWhereInput;

export const latestSigningAgreement = {
  where: publishedSigningAgreement,
  orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
  take: 1,
} satisfies Prisma.ServicePlanVersion$agreementsArgs;

export function effectivePlanWindow(
  now: Date,
): Prisma.ServicePlanVersionWhereInput {
  return {
    effectiveFrom: { lte: now },
    OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
  };
}

export function isPublishedTariffEffective(
  tariff: { status: string; effectiveFrom: Date; effectiveTo: Date | null },
  now: Date,
): boolean {
  return (
    tariff.status === 'PUBLISHED' &&
    tariff.effectiveFrom <= now &&
    (!tariff.effectiveTo || tariff.effectiveTo > now)
  );
}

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
  const date = new Date(`${billingDate(now)}T00:00:00Z`);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

/** Plan changes store a business date, not the UTC instant at which it starts. */
export function planChangeEffectiveAt(date: Date): Date {
  return new Date(`${date.toISOString().slice(0, 10)}T00:00:00+07:00`);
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
