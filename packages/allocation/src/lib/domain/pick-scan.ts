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
  expected: {
    bin: string;
    sku: string;
    lot: string;
    remaining: number;
    /**
     * The lot is implied by the bin: the SKU is not expiry-tracked and the bin holds exactly one
     * of its lots. ORCA receipt lots (`RCV-…`) are system codes that are not printed on goods.
     */
    isLotImplied: boolean;
  },
  scan: { binScan: string; skuScan: string; lotScan?: string; qty: number },
): void {
  const lotScan = scan.lotScan?.trim() ?? '';
  if (!lotScan && !expected.isLotImplied)
    throw pickError(
      'LOT_SCAN_REQUIRED',
      'Scan the lot: this SKU is expiry-tracked or the bin holds several lots.',
      'VALIDATION',
    );
  for (const [code, actual, wanted] of [
    ['WRONG_BIN', scan.binScan, expected.bin],
    ['WRONG_SKU', scan.skuScan, expected.sku],
    ['WRONG_LOT', lotScan || expected.lot, expected.lot],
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
