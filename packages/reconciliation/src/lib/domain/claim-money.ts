import { ApplicationError } from '@orca/shared';

/** VND stays integer all the way through multiplication and contract capping. */
export function claimCompensation(
  declaredCostVnd: string,
  units: number,
  capVnd: string,
): string {
  if (
    !/^(0|[1-9]\d{0,19})$/.test(declaredCostVnd) ||
    !/^(0|[1-9]\d{0,19})$/.test(capVnd) ||
    !Number.isSafeInteger(units) ||
    units < 1 ||
    units > 2147483647
  ) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'CLAIM.AMOUNT_INVALID',
      messageKey: 'claim.AMOUNT_INVALID',
      message:
        'Claim requires whole nonnegative VND and a positive integer quantity.',
    });
  }
  const declaredTotal = BigInt(declaredCostVnd) * BigInt(units);
  const cap = BigInt(capVnd);
  return (declaredTotal < cap ? declaredTotal : cap).toString();
}
