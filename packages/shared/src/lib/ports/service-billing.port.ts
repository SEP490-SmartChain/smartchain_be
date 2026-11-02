/** SS-999: internal business-effect contract. Never expose this command as a seller HTTP mutation. */
export const SERVICE_FEE_UNITS = {
  PICK_PACK_ORDER: 'ORDER',
  INBOUND_CARTON: 'CARTON',
  RETURN_HANDLING: 'PARCEL',
  STORAGE_M3_DAY: 'M3_DAY',
  COMBO: 'COMBO',
  PACKING_MATERIAL: 'UNIT',
  DISPOSAL: 'UNIT',
} as const;

export type ServiceFeeType = keyof typeof SERVICE_FEE_UNITS;
export type ServiceFeeUnit = (typeof SERVICE_FEE_UNITS)[ServiceFeeType];

export interface RecordServiceFee {
  /** Seller from the committed source; part of every financial business key. */
  readonly tenantId: string;
  readonly type: ServiceFeeType;
  /** Exact positive decimal quantity, at most six fractional digits. */
  readonly qty: string;
  /** Stable source-operation kind; together with fee type and ID identifies the effect. */
  readonly refType: string;
  /** Original business operation, never the delivery/queue attempt UUID. */
  readonly refId: string;
}

export interface ServiceBillingEvidence {
  /** Durable committed source event; supplies event time, contract and physical quantities. */
  readonly sourceEventId: string;
}

/** Produced only by a trusted scoped worker after its physical/business effect commits. */
export interface ServiceBillingIntentPayload extends RecordServiceFee {
  readonly contractId: string;
  readonly eventAt: string;
  readonly orderKind?: 'SALES' | 'WITHDRAWAL';
}

export interface RecordedServiceFee {
  readonly eventIds: readonly string[];
  readonly amountVnd: string;
  readonly isReplay: boolean;
}

export abstract class ServiceBillingPort {
  abstract record(
    input: RecordServiceFee,
    evidence: ServiceBillingEvidence,
  ): Promise<RecordedServiceFee>;
}
