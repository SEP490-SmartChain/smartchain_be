import { compareCarrierSettlement } from './carrier-remittance';
import type { ParsedSettlementLine, SettlementRow } from './settlement-file';

/** Expectations frozen on the batch carrier's shipment (BR-39: same carrier only). */
export interface ShipmentExpectation {
  readonly shipmentId: string | null;
  readonly tenantId: string | null;
  readonly expectedCodVnd: string;
  readonly expectedPurchaseFeeVnd: string;
  readonly chargeableWeightG: number;
  /** Number of same-carrier shipments with this tracking number. */
  readonly matches: number;
}

export type SettlementMatchStatus =
  | 'AUTO_MATCHED'
  | 'NOT_FOUND'
  | 'AMBIGUOUS'
  | 'RETURN'
  | 'INVALID';

/** Persisted record contract of `orca_recon_store_chunk`; money is integer VND strings. */
export interface SettlementRecord {
  readonly rowNumber: number;
  readonly trackingNumber: string;
  readonly shipmentId: string;
  readonly tenantId: string;
  readonly matchStatus: SettlementMatchStatus;
  readonly discrepancies: readonly string[];
  readonly expectedFeeVnd: string;
  readonly actualFeeVnd: string;
  readonly feeDifferenceVnd: string;
  readonly expectedCodVnd: string;
  readonly collectedCodVnd: string;
  readonly remittedCodVnd: string;
  readonly codDifferenceVnd: string;
  readonly withheldFreightVnd: string;
  readonly remittanceBasis: 'NET_OF_FREIGHT';
  readonly expectedChargeableWeightG: number;
  readonly raw:
    | SettlementRow
    | { readonly line: string; readonly reason: string };
}

/**
 * UC-139/140: classify one settlement row. Purchase freight is compared with the frozen purchase
 * cost (MATCHED / OVERCHARGED / UNDERCHARGED by RECON_TOLERANCE); COD is grossed up from the net
 * remittance exactly once. Returns and unmatched rows never carry a COD amount to credit.
 */
export function buildSettlementRecord(
  row: SettlementRow,
  expectation: ShipmentExpectation,
  freightToleranceVnd: string,
): SettlementRecord {
  const actualFee = BigInt(row.shippingFeeVnd) + BigInt(row.returnFeeVnd);
  const base = {
    rowNumber: row.rowNumber,
    trackingNumber: row.waybill,
    shipmentId: '',
    tenantId: '',
    expectedFeeVnd: '0',
    actualFeeVnd: actualFee.toString(),
    feeDifferenceVnd: actualFee.toString(),
    expectedCodVnd: '0',
    collectedCodVnd: row.codCollectedVnd,
    remittedCodVnd: row.netVnd,
    codDifferenceVnd: '',
    withheldFreightVnd: actualFee.toString(),
    remittanceBasis: 'NET_OF_FREIGHT' as const,
    expectedChargeableWeightG: 0,
    raw: row,
  };
  if (
    expectation.matches === 0 ||
    !expectation.shipmentId ||
    !expectation.tenantId
  )
    return { ...base, matchStatus: 'NOT_FOUND', discrepancies: ['NOT_FOUND'] };
  if (expectation.matches > 1)
    return { ...base, matchStatus: 'AMBIGUOUS', discrepancies: ['AMBIGUOUS'] };
  const expectedFee = BigInt(expectation.expectedPurchaseFeeVnd);
  const matched = {
    ...base,
    shipmentId: expectation.shipmentId,
    tenantId: expectation.tenantId,
    expectedFeeVnd: expectation.expectedPurchaseFeeVnd,
    feeDifferenceVnd: (actualFee - expectedFee).toString(),
    expectedCodVnd: expectation.expectedCodVnd,
    expectedChargeableWeightG: expectation.chargeableWeightG,
  };
  const freight = freightClass(
    actualFee - expectedFee,
    BigInt(freightToleranceVnd),
  );
  const freightDiscrepancies = freight === 'MATCHED' ? [] : [freight];
  if (row.status === 'RETURNED')
    return {
      ...matched,
      matchStatus: 'RETURN',
      discrepancies: freightDiscrepancies,
    };
  if (BigInt(row.netVnd) < 0n) {
    // Fees above collected COD: nothing is remitted, so compare collected COD directly.
    const codDifference =
      BigInt(row.codCollectedVnd) - BigInt(expectation.expectedCodVnd);
    return {
      ...matched,
      matchStatus: 'AUTO_MATCHED',
      codDifferenceVnd: codDifference.toString(),
      discrepancies: [
        ...(codDifference === 0n ? [] : ['COD_MISMATCH']),
        ...freightDiscrepancies,
      ],
    };
  }
  const comparison = compareCarrierSettlement({
    remittance: {
      basis: 'NET_OF_FREIGHT',
      remittedCodVnd: row.netVnd,
      withheldPurchaseFreightVnd: actualFee.toString(),
      collectedCodVnd: row.codCollectedVnd,
    },
    expectedCodVnd: expectation.expectedCodVnd,
    expectedPurchaseFreightVnd: expectation.expectedPurchaseFeeVnd,
    actualPurchaseFreightVnd: actualFee.toString(),
    freightToleranceVnd,
  });
  return {
    ...matched,
    matchStatus: 'AUTO_MATCHED',
    codDifferenceVnd: comparison.grossCodDifferenceVnd,
    discrepancies: [
      ...comparison.discrepancies.filter((d) => d !== 'FREIGHT_MISMATCH'),
      ...freightDiscrepancies,
    ],
  };
}

function freightClass(
  difference: bigint,
  tolerance: bigint,
): 'MATCHED' | 'OVERCHARGED' | 'UNDERCHARGED' {
  const absolute = difference < 0n ? -difference : difference;
  // BR-39: differences below RECON_TOLERANCE are MATCHED (strict boundary, as in SS-1316).
  if (absolute < tolerance || absolute === 0n) return 'MATCHED';
  return difference > 0n ? 'OVERCHARGED' : 'UNDERCHARGED';
}

/** A malformed row is kept as INVALID evidence with its reason; it never carries money. */
export function buildInvalidSettlementRecord(
  line: Extract<ParsedSettlementLine, { ok: false }>,
): SettlementRecord {
  return {
    rowNumber: line.rowNumber,
    trackingNumber: line.waybill,
    shipmentId: '',
    tenantId: '',
    matchStatus: 'INVALID',
    discrepancies: [`INVALID_ROW:${line.reason}`],
    expectedFeeVnd: '0',
    actualFeeVnd: '0',
    feeDifferenceVnd: '0',
    expectedCodVnd: '0',
    collectedCodVnd: '',
    remittedCodVnd: '',
    codDifferenceVnd: '',
    withheldFreightVnd: '',
    remittanceBasis: 'NET_OF_FREIGHT',
    expectedChargeableWeightG: 0,
    raw: { line: line.raw, reason: line.reason },
  };
}
