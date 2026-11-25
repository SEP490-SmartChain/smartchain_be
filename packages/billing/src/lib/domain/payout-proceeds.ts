/** BR-52: bank overpayments fund services/closeout, never a withdrawable wallet. */
export function isPayoutProceeds(
  entryType: string,
  sourceType: string,
): boolean {
  return (
    ['COD_CREDIT', 'CLAIM_CREDIT'].includes(entryType) ||
    (entryType === 'ADJUST' &&
      ['PAYOUT_DISPUTE', 'APPROVED_FEE_CORRECTION', 'CARRIER_DISPUTE'].includes(
        sourceType,
      ))
  );
}
