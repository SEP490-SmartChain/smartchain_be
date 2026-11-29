import type { DeliveryTier } from '../../domain/carrier-quote-ranking';

export const TIERS = ['ECONOMY', 'BALANCED', 'EXPRESS'] as const;
export type Tier = (typeof TIERS)[number];

// Compile-time two-way equivalence check with existing dispatch DeliveryTier union.
type AssertEqual<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : never;
const _tierMatchesDeliveryTier: AssertEqual<Tier, DeliveryTier> = true;
void _tierMatchesDeliveryTier;

/** Nonnegative integer VND encoded as a canonical base-10 decimal string. */
export type Vnd = string;

export const QUOTE_REASONS = [
  'TEMPORARY',
  'ADDRESS_UNMAPPED',
  'ETA_UNAVAILABLE',
  'NO_QUOTE',
  'UNSERVICEABLE',
] as const;
export type QuoteReason = (typeof QUOTE_REASONS)[number];

export interface Origin {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface ParcelDimensions {
  readonly weightG: number;
  readonly lengthCm: number;
  readonly widthCm: number;
  readonly heightCm: number;
  readonly itemCount: number;
}

export interface EstimateInput {
  readonly originWarehouseId: string;
  readonly toProvinceCode: string;
  readonly toWardCode: string;
  readonly parcel: ParcelDimensions;
  readonly declaredValueVnd: Vnd;
  readonly codVnd: Vnd;
}

export type TierResult =
  | {
      readonly tier: Tier;
      readonly status: 'QUOTED';
      readonly amountVnd: Vnd;
      readonly deliveryDays: number | null;
    }
  | {
      readonly tier: Tier;
      readonly status: 'UNAVAILABLE';
      readonly reason: QuoteReason;
    };

export interface EstimateResult {
  readonly basis: 'ONE_PARCEL_ASSUMPTION';
  readonly origin: Origin;
  readonly input: EstimateInput;
  readonly quotedAt: string;
  readonly refreshAfter: string;
  readonly tiers: readonly [TierResult, TierResult, TierResult];
}

export interface QuoteActor {
  readonly tenantId: string;
  readonly sellerUserId: string;
  readonly sellerStatus?:
    | 'PENDING_ACTIVATION'
    | 'ACTIVE'
    | 'SUSPENDED'
    | 'CLOSED';
}

export interface QuoteCandidate {
  readonly providerKey: string;
  readonly serviceId: string;
  readonly carrierId: string;
  readonly carrierCode?: 'GHN' | 'GHTK';
  readonly serviceName?: string;
  readonly maxWeightG?: number | null;
  readonly maxLengthCm?: number | null;
  readonly maxWidthCm?: number | null;
  readonly maxHeightCm?: number | null;
  readonly maxDimensionSumCm?: number | null;
}

export type CarrierAnswer =
  | {
      readonly kind: 'PRICED';
      readonly amountVnd: Vnd;
      readonly deliveryDays: number | null;
    }
  | {
      readonly kind: 'FAILED';
      readonly reason: QuoteReason;
    };

export interface TierCandidates {
  readonly tier: Tier;
  readonly selection: 'ORDERED_RULE' | 'RANK_BY_TIER';
  readonly candidates: readonly QuoteCandidate[];
  /** When Seller review includes all active carriers alongside a matched Admin rule, these rule service IDs keep priority order. */
  readonly preferredServiceIds?: readonly string[];
}

export interface OrderLookupAssumption {
  readonly fulfillmentOrderId: string | null;
  readonly originWarehouseId?: string;
  readonly parcel?: ParcelDimensions;
}

export interface OrderLookupItem {
  readonly orderId: string;
  readonly assumptions?: readonly OrderLookupAssumption[];
}

export type ParcelInputField = 'origin' | 'parcel' | 'oneParcelConfirmation';

export type OrderParcelUnavailableReason =
  | QuoteReason
  | 'ORIGIN_UNAVAILABLE'
  | 'ORDER_DATA_CHANGED'
  | 'ORDER_DATA_INCOMPLETE';

export type SellerReviewFreight =
  | {
      readonly state: 'APPROVED';
      readonly amountVnd: Vnd;
      readonly bookingState?: 'BOOKING_PENDING' | 'RECORDED_FEE_MISSING';
    }
  | {
      readonly state: 'REVIEW_REQUIRED';
      readonly reason: 'PRICE_CHANGED' | 'SERVICE_UNAVAILABLE';
      readonly previousAmountVnd: Vnd;
      readonly newAmountVnd: Vnd | null;
      readonly canChoose: boolean;
    };

export type ParcelFreight =
  | SellerReviewFreight
  | {
      readonly state: 'RECORDED';
      readonly amountVnd: Vnd;
      readonly recordedAt: string;
    }
  | {
      readonly state: 'ESTIMATED';
      readonly amountVnd: Vnd;
      readonly quotedAt: string;
      readonly refreshAfter: string;
      readonly tier: Tier;
      readonly basis: 'ASSUMED' | 'PACKED';
      readonly origin: Origin;
    }
  | {
      readonly state:
        | 'NOT_QUOTED'
        | 'BOOKING_PENDING'
        | 'RECORDED_FEE_MISSING'
        | 'NOT_APPLICABLE';
    }
  | {
      readonly state: 'NEEDS_INPUT';
      readonly fields: readonly ParcelInputField[];
    }
  | {
      readonly state: 'UNAVAILABLE';
      readonly reason: OrderParcelUnavailableReason;
    };

export interface FreightSubtotalGroup {
  readonly count: number;
  readonly subtotalVnd: Vnd | null;
}

export type OrderFreightRow =
  | {
      readonly orderId: string;
      readonly state: 'NOT_FOUND';
    }
  | {
      readonly orderId: string;
      readonly state: 'VISIBLE';
      readonly orderVersion: number;
      readonly sourceRevision: string;
      readonly asOf: string;
      readonly parcels: readonly {
        readonly fulfillmentOrderId: string | null;
        readonly parcelNumber?: number;
        readonly trackingNumber?: string | null;
        readonly carrierCode?: string | null;
        readonly freight: ParcelFreight;
      }[];
      readonly recorded: FreightSubtotalGroup;
      readonly estimated: FreightSubtotalGroup;
      readonly parcelCount: number | null;
    };

export interface ProjectedOrderChild {
  readonly fulfillmentOrderId: string;
  readonly sequenceNo: number;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly warehouseActive: boolean;
  readonly status: string;
  readonly version: number;
  readonly codVnd: Vnd;
  readonly itemQty: number;
  readonly itemValueVnd: Vnd;
  readonly sellerReviewFreight?: SellerReviewFreight;
  readonly estimatedParcel?: ParcelDimensions | null;
  readonly packing: {
    readonly id: string;
    readonly version: number;
    readonly packedAt: string | null;
    readonly contentVerifiedAt: string | null;
    readonly actualWeightG: number;
    readonly actualLengthCm: string | number;
    readonly actualWidthCm: string | number;
    readonly actualHeightCm: string | number;
  } | null;
  readonly outboundShipment: {
    readonly hasConfirmed: boolean;
    readonly hasPending: boolean;
    readonly fingerprint: string;
    readonly trackingNumber?: string | null;
    readonly carrierCode?: string | null;
  };
  readonly recordedFreight: {
    readonly billableEventId: string;
    readonly amountVnd: Vnd;
    readonly recordedAt: string;
  } | null;
}

export interface ProjectedSellerOrder {
  readonly orderId: string;
  readonly kind: 'SALES' | 'WITHDRAWAL';
  readonly status: string;
  readonly version: number;
  readonly deliveryTier: Tier;
  readonly toProvinceCode: string;
  readonly toWardCode: string;
  readonly toDistrictCode: string | null;
  readonly collectionMode: string | null;
  readonly isAutoCod?: boolean;
  readonly dispatchMode?: 'AUTO' | 'SELLER_REVIEW' | null;
  readonly codAmountVnd: Vnd;
  readonly customerShippingFeeVnd: Vnd;
  readonly shippingFeePayer: 'SENDER' | 'RECIPIENT';
  readonly declaredValueVnd: Vnd;
  readonly totalItemQty: number;
  readonly sourceRevision: string;
  readonly eligibleWarehouseIds: readonly string[];
  readonly children: readonly ProjectedOrderChild[];
}

export const SELLER_QUOTE_REFRESH_WINDOW_MS = 5 * 60 * 1000;
export const SELLER_QUOTE_INPUT_MONEY_MAX = '999999999999';
export const SELLER_QUOTE_MAX_STATUS_ORDER_IDS = 100;
export const SELLER_QUOTE_MAX_LOOKUP_ORDER_IDS = 5;
