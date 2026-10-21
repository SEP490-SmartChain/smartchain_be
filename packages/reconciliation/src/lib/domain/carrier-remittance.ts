import { ApplicationError } from '@orca/shared';

export interface CarrierRemittanceInput {
  readonly basis: 'GROSS' | 'NET_OF_FREIGHT';
  readonly remittedCodVnd: string;
  readonly withheldPurchaseFreightVnd: string;
  /** Optional independent carrier evidence of the amount actually collected from the buyer. */
  readonly collectedCodVnd?: string;
}

export interface NormalizedCarrierRemittance {
  readonly basis: CarrierRemittanceInput['basis'];
  readonly grossCodVnd: string;
  readonly netRemittedVnd: string;
  readonly withheldPurchaseFreightVnd: string;
  readonly collectedEvidenceMatches: boolean | null;
}

function invalid(reason: string): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'RECONCILIATION.INVALID_REMITTANCE',
    message: 'Carrier remittance requires review.',
    details: { reason },
  });
}

function money(value: string): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value)) {
    throw invalid('INTEGER_VND_REQUIRED');
  }
  return BigInt(value);
}

/**
 * SS-1316 / BR-39: normalize carrier cash evidence before comparing parcel COD.
 * This calculation never verifies bank evidence or posts the ledger. A net remittance
 * must be grossed up once; subtracting seller freight from net would charge carrier freight twice.
 */
export function normalizeCarrierRemittance(
  input: CarrierRemittanceInput,
): NormalizedCarrierRemittance {
  const net = money(input.remittedCodVnd);
  const withheld = money(input.withheldPurchaseFreightVnd);
  if (input.basis !== 'GROSS' && input.basis !== 'NET_OF_FREIGHT')
    throw invalid('BASIS_REQUIRED');
  if (input.basis === 'GROSS' && withheld !== 0n)
    throw invalid('GROSS_WITH_WITHHELD_FREIGHT');
  const gross = input.basis === 'NET_OF_FREIGHT' ? net + withheld : net;
  const grossText = gross.toString();
  if (grossText.length > 20) throw invalid('AMOUNT_OUT_OF_RANGE');
  return {
    basis: input.basis,
    grossCodVnd: grossText,
    netRemittedVnd: net.toString(),
    withheldPurchaseFreightVnd: withheld.toString(),
    collectedEvidenceMatches:
      input.collectedCodVnd === undefined
        ? null
        : money(input.collectedCodVnd) === gross,
  };
}

export interface CarrierSettlementComparison {
  readonly grossCodDifferenceVnd: string;
  readonly purchaseFreightDifferenceVnd: string;
  readonly discrepancies: readonly (
    | 'COD_MISMATCH'
    | 'FREIGHT_MISMATCH'
    | 'COLLECTION_REMITTANCE_MISMATCH'
  )[];
}

/** Compare against the packed parcel's frozen COD/purchase cost, never the seller's freight tariff. */
export function compareCarrierSettlement(input: {
  readonly remittance: CarrierRemittanceInput;
  readonly expectedCodVnd: string;
  readonly expectedPurchaseFreightVnd: string;
  readonly actualPurchaseFreightVnd: string;
  readonly freightToleranceVnd: string;
}): CarrierSettlementComparison {
  const normalized = normalizeCarrierRemittance(input.remittance);
  const codDifference =
    money(normalized.grossCodVnd) - money(input.expectedCodVnd);
  const freightDifference =
    money(input.actualPurchaseFreightVnd) -
    money(input.expectedPurchaseFreightVnd);
  const tolerance = money(input.freightToleranceVnd);
  const discrepancies: CarrierSettlementComparison['discrepancies'][number][] =
    [];
  if (codDifference !== 0n) discrepancies.push('COD_MISMATCH');
  // BR-39 says differences below the configured tolerance are matched (strict boundary).
  const absoluteFreightDifference =
    freightDifference < 0n ? -freightDifference : freightDifference;
  if (
    absoluteFreightDifference !== 0n &&
    absoluteFreightDifference >= tolerance
  )
    discrepancies.push('FREIGHT_MISMATCH');
  if (normalized.collectedEvidenceMatches === false)
    discrepancies.push('COLLECTION_REMITTANCE_MISMATCH');
  return {
    grossCodDifferenceVnd: codDifference.toString(),
    purchaseFreightDifferenceVnd: freightDifference.toString(),
    discrepancies,
  };
}
