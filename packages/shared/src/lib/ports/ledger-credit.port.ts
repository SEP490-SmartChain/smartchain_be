export interface LedgerCreditSource {
  readonly tenantId: string;
  readonly sourceType:
    | 'RECONCILIATION_POSTING'
    | 'APPROVED_CLAIM'
    | 'PAYMENT_TRANSACTION';
  readonly sourceId: string;
}

/** Internal verified-evidence boundary. Never expose arbitrary credit amounts to a seller. */
export abstract class LedgerCreditPort {
  abstract credit(
    source: LedgerCreditSource,
  ): Promise<{ entryIds: readonly string[]; isReplay: boolean }>;
}
