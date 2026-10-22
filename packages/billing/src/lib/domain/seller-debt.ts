import { Prisma } from '@prisma/client';

import { billingDate } from './billing-calendar';
import { commercialError } from './commercial.errors';

export interface DebtLedgerRow {
  readonly id: string;
  readonly signedAmountVnd: Prisma.Decimal;
  readonly postedAt: Date;
}

export interface SellerDebt {
  readonly balanceVnd: string;
  readonly debtVnd: string;
  readonly oldestUnpaidAt: string | null;
  readonly isOverLimit: boolean;
  readonly isOverdue: boolean;
  readonly isBlocked: boolean;
}

/** BR-52: settle oldest posted debt first; partial receipts do not reset its age. */
export function sellerDebt(
  rows: readonly DebtLedgerRow[],
  creditLimitVnd: Prisma.Decimal,
  now: Date,
  dueDays = 7,
): SellerDebt {
  if (!Number.isInteger(dueDays) || dueDays < 1 || creditLimitVnd.isNegative())
    throw commercialError(
      'DEBT_POLICY_INVALID',
      'A valid debt policy is required.',
      'VALIDATION',
    );
  const today = new Date(`${billingDate(now)}T00:00:00Z`);
  const outstanding: { amount: Prisma.Decimal; postedAt: Date }[] = [];
  let head = 0;
  let credit = new Prisma.Decimal(0);
  let balance = new Prisma.Decimal(0);
  const ordered = [...rows].sort(
    (a, b) =>
      a.postedAt.getTime() - b.postedAt.getTime() || a.id.localeCompare(b.id),
  );
  for (const row of ordered) {
    if (row.postedAt > now) continue;
    balance = balance.plus(row.signedAmountVnd);
    if (row.signedAmountVnd.isPositive()) {
      credit = credit.plus(row.signedAmountVnd);
      while (credit.gt(0) && head < outstanding.length) {
        const debt = outstanding[head];
        if (!debt) break;
        const settled = Prisma.Decimal.min(credit, debt.amount);
        credit = credit.minus(settled);
        debt.amount = debt.amount.minus(settled);
        if (debt.amount.isZero()) head++;
      }
    } else if (row.signedAmountVnd.isNegative()) {
      const debit = row.signedAmountVnd.negated();
      const funded = Prisma.Decimal.min(credit, debit);
      credit = credit.minus(funded);
      if (debit.gt(funded))
        outstanding.push({
          amount: debit.minus(funded),
          postedAt: row.postedAt,
        });
    }
  }
  const debt = Prisma.Decimal.max(0, balance.negated());
  const oldest = debt.gt(0) ? outstanding[head]?.postedAt : undefined;
  const ageDays = oldest
    ? (today.getTime() -
        new Date(`${billingDate(oldest)}T00:00:00Z`).getTime()) /
      86400000
    : 0;
  const isOverLimit = debt.gt(creditLimitVnd);
  const isOverdue = debt.gt(0) && ageDays > dueDays;
  return {
    balanceVnd: balance.toFixed(0),
    debtVnd: debt.toFixed(0),
    oldestUnpaidAt: oldest?.toISOString() ?? null,
    isOverLimit,
    isOverdue,
    isBlocked: isOverLimit || isOverdue,
  };
}
