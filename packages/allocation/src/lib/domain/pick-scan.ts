import { ApplicationError } from '@orca/shared';
export function pickError(
  code: string,
  message: string,
  category:
    | 'VALIDATION'
    | 'CONFLICT'
    | 'BUSINESS_RULE'
    | 'AUTHORIZATION'
    | 'NOT_FOUND' = 'CONFLICT',
): ApplicationError {
  return new ApplicationError({
    category,
    code: `PICK.${code}`,
    message,
    messageKey: 'picking.failed',
  });
}
export function validatePickScan(
  expected: { bin: string; sku: string; lot: string; remaining: number },
  scan: { binScan: string; skuScan: string; lotScan: string; qty: number },
): void {
  for (const [code, actual, wanted] of [
    ['WRONG_BIN', scan.binScan, expected.bin],
    ['WRONG_SKU', scan.skuScan, expected.sku],
    ['WRONG_LOT', scan.lotScan, expected.lot],
  ]) {
    if (actual !== wanted)
      throw pickError(
        code ?? 'INVALID_SCAN',
        'The scan does not match the assigned pick line.',
        'BUSINESS_RULE',
      );
  }
  if (
    !Number.isSafeInteger(scan.qty) ||
    scan.qty < 1 ||
    scan.qty > expected.remaining
  )
    throw pickError(
      'OVER_PICK',
      'Quantity exceeds the unpicked reservation.',
      'BUSINESS_RULE',
    );
}
