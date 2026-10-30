import { allocationError, exactVnd } from './allocation-plan';

export interface ExpiryLossInput {
  readonly quantity: number;
  readonly allocated: number;
  readonly dailyVelocity: string;
  readonly remainingDays: number;
  readonly unitCostVnd: string;
  readonly priorSalesUnits?: string;
}

/** Deterministic exposure, not a calibrated probability: unsold units after FEFO demand. */
export function expiryExposure(input: ExpiryLossInput): {
  lossVnd: string;
  cumulativeSalesUnits: string;
} {
  const prior = input.priorSalesUnits ?? '0';
  if (
    ![input.quantity, input.allocated, input.remainingDays].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    ) ||
    input.allocated > input.quantity ||
    !/^\d+(?:\.\d{1,18})?$/.test(input.dailyVelocity) ||
    !/^\d+(?:\.\d{1,18})?$/.test(prior)
  )
    throw allocationError(
      'INVALID_RISK_INPUT',
      'Valid stock, velocity and shelf life are required.',
      'VALIDATION',
    );
  const [whole = '0', fraction = ''] = input.dailyVelocity.split('.');
  const [priorWhole = '0', priorFraction = ''] = prior.split('.');
  const precision = Math.max(fraction.length, priorFraction.length);
  const scale = 10n ** BigInt(precision);
  const velocity = BigInt(whole + fraction.padEnd(precision, '0'));
  const previousSales = BigInt(
    priorWhole + priorFraction.padEnd(precision, '0'),
  );
  const capacity = velocity * BigInt(input.remainingDays) - previousSales;
  const remaining = BigInt(input.quantity - input.allocated) * scale;
  const unsold = remaining - (capacity > 0n ? capacity : 0n);
  const cost = exactVnd(input.unitCostVnd);
  const sold = remaining - (unsold > 0n ? unsold : 0n);
  const digits = (previousSales + sold).toString().padStart(precision + 1, '0');
  return {
    lossVnd:
      unsold > 0n ? ((unsold * cost + scale - 1n) / scale).toString() : '0',
    cumulativeSalesUnits: precision
      ? `${digits.slice(0, -precision)}.${digits.slice(-precision)}`
      : digits,
  };
}

export function expectedExpiryLoss(input: ExpiryLossInput): string {
  return expiryExposure(input).lossVnd;
}
