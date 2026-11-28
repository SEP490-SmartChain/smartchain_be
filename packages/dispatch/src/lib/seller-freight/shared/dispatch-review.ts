import type { OrderLookupItem, QuoteActor, Tier, Vnd } from './entities';

export type DispatchMode = 'AUTO' | 'SELLER_REVIEW';

export interface DispatchReviewInput {
  readonly items: readonly OrderLookupItem[];
  readonly deliveryTier: Tier;
  readonly includeQuoteValidity?: boolean;
}

export interface ParcelOffer {
  readonly parcelRef: string;
  readonly carrierName: string;
  readonly serviceName: string;
  readonly amountVnd: Vnd;
}

export interface OrderOption {
  readonly optionRef: string;
  readonly parcels: readonly ParcelOffer[];
  readonly totalVnd: Vnd;
}

export type DispatchReviewRow =
  | {
      readonly orderId: string;
      readonly state: 'QUOTED';
      readonly recommendedRef: string;
      readonly expiresAt?: string;
      readonly sourceRevision?: string;
      readonly options: readonly OrderOption[];
    }
  | {
      readonly orderId: string;
      readonly state: 'UNAVAILABLE';
      readonly reason: string;
    };

export interface SelectedOrderOption {
  readonly orderId: string;
  readonly optionRef: string;
}

export type DispatchConfirmRow =
  | { readonly orderId: string; readonly state: 'ACCEPTED' }
  | {
      readonly orderId: string;
      readonly state: 'REJECTED';
      readonly reason: string;
    };

export abstract class DispatchReviewPort {
  abstract suggest(
    actor: QuoteActor,
    input: DispatchReviewInput,
  ): Promise<readonly DispatchReviewRow[]>;

  abstract confirm(
    actor: QuoteActor,
    items: readonly SelectedOrderOption[],
    idempotencyKey: string,
  ): Promise<readonly DispatchConfirmRow[]>;
}
