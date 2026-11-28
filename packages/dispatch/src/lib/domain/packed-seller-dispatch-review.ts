import type { DeliveryTier } from './carrier-quote-ranking';

export const MANUAL_DISPATCH_REQUOTE = 'DISPATCH.SELLER_REQUOTE_REQUIRED';
export const MANUAL_DISPATCH_REJECTED = 'DISPATCH.SELLER_SERVICE_REJECTED';
/** Strictly exceeds the 5-minute max outbox defer backoff so Seller can always confirm before refresh. */
export const PACKED_REVIEW_LIFETIME_MS = 6 * 60 * 1000;

interface SellerDispatchTerms {
  readonly carrierId: string;
  readonly serviceId: string;
  readonly amountVnd: string;
}

export interface PackedSellerDispatchTerms {
  readonly deliveryTier: DeliveryTier;
  readonly estimated: SellerDispatchTerms;
  readonly approved: SellerDispatchTerms | null;
}

export type PackedReviewReason = 'PRICE_CHANGED' | 'SERVICE_UNAVAILABLE';
export interface PackedReviewOffer extends SellerDispatchTerms {
  readonly optionRef: string;
  readonly carrierName: string;
  readonly serviceName: string;
  readonly codVnd: string;
  readonly markupVersion: number;
}
