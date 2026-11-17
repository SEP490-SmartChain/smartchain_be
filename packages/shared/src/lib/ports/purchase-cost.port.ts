/** One weight band of a carrier purchase card, as stored in carrier_rate_cards. */
export interface PurchaseCostBand {
  minWeightG: number;
  maxWeightG: number | null;
  includedWeightG: number;
  stepWeightG: number;
  basePriceVnd: string;
  stepPriceVnd: string;
}

/** A published purchase card for one carrier service and zone. */
export interface PurchaseCostCard {
  /** The card's rounding policy (carrier_rate_cards.rounding_policy). */
  policy: unknown;
  bands: readonly PurchaseCostBand[];
}

/**
 * What ORCA pays a carrier for an outbound parcel of the given weight, priced with the same
 * arithmetic as shipment rating. Null when no band of the card covers the weight.
 */
export abstract class PurchaseCostPort {
  abstract priceAt(card: PurchaseCostCard, weightG: number): number | null;
}
