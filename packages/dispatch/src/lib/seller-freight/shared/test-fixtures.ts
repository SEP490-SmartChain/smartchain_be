import {
  TIERS,
  type CarrierAnswer,
  type EstimateInput,
  type EstimateResult,
  type OrderFreightRow,
  type Origin,
  type ProjectedOrderChild,
  type ProjectedSellerOrder,
  type QuoteActor,
  type QuoteCandidate,
  type Tier,
  type TierCandidates,
  type TierResult,
} from './entities';

export const SYNTHETIC_SELLER_A_TENANT_ID =
  '00000100-0000-4000-8000-000000000001';
export const SYNTHETIC_SELLER_A_OWNER_ID =
  '00000200-0000-4000-8000-000000000001';
export const SYNTHETIC_SELLER_B_TENANT_ID =
  '00000100-0000-4000-8000-000000000002';
export const SYNTHETIC_SELLER_B_OWNER_ID =
  '00000200-0000-4000-8000-000000000003';
export const SYNTHETIC_WAREHOUSE_PRIMARY_ID =
  '00000400-0000-4000-8000-000000000001';
export const SYNTHETIC_WAREHOUSE_OUTSIDE_CONTRACT_ID =
  '00000400-0000-4000-8000-000000000002';
export const SYNTHETIC_WAREHOUSE_ZERO_STOCK_ID =
  '00000400-0000-4000-8000-000000000003';

export function makeActorScope(
  overrides: Partial<QuoteActor> = {},
): QuoteActor {
  return {
    tenantId: SYNTHETIC_SELLER_A_TENANT_ID,
    sellerUserId: SYNTHETIC_SELLER_A_OWNER_ID,
    sellerStatus: 'ACTIVE',
    ...overrides,
  };
}

export function makeOrigin(overrides: Partial<Origin> = {}): Origin {
  return {
    id: SYNTHETIC_WAREHOUSE_PRIMARY_ID,
    code: 'HCM-01',
    name: 'Kho Thủ Đức',
    ...overrides,
  };
}

export function makeQuoteInput(
  overrides: Partial<EstimateInput> = {},
): EstimateInput {
  return {
    originWarehouseId: SYNTHETIC_WAREHOUSE_PRIMARY_ID,
    toProvinceCode: '01',
    toWardCode: '01001',
    parcel: {
      weightG: 500,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      itemCount: 1,
      ...overrides.parcel,
    },
    declaredValueVnd: '200000',
    codVnd: '200000',
    ...overrides,
  };
}

export function makeQuoteResult(
  overrides: Partial<EstimateResult> = {},
): EstimateResult {
  const input = makeQuoteInput(overrides.input);
  const origin = makeOrigin(overrides.origin);
  const defaultTiers: readonly [TierResult, TierResult, TierResult] = [
    { tier: 'ECONOMY', status: 'QUOTED', amountVnd: '32000', deliveryDays: 3 },
    { tier: 'BALANCED', status: 'QUOTED', amountVnd: '32000', deliveryDays: 2 },
    { tier: 'EXPRESS', status: 'UNAVAILABLE', reason: 'ETA_UNAVAILABLE' },
  ];
  return {
    basis: 'ONE_PARCEL_ASSUMPTION',
    origin,
    input,
    quotedAt: '2026-11-28T03:35:00.000Z',
    refreshAfter: '2026-11-28T03:40:00.000Z',
    tiers: overrides.tiers ?? defaultTiers,
    ...overrides,
  };
}

export function makeCarrierAnswers(
  overrides: Readonly<Record<string, CarrierAnswer>> = {},
): Readonly<Record<string, CarrierAnswer>> {
  return {
    'acc-ghn-2:svc-ghn-2': {
      kind: 'PRICED',
      amountVnd: '35000',
      deliveryDays: 1,
    },
    'acc-ghtk-road:svc-ghtk-road': {
      kind: 'PRICED',
      amountVnd: '32000',
      deliveryDays: 3,
    },
    ...overrides,
  };
}

export function makeTierCandidatesFixture(
  options: {
    readonly orderedRuleTier?: Tier;
    readonly candidates?: readonly QuoteCandidate[];
  } = {},
): readonly TierCandidates[] {
  const candidates: readonly QuoteCandidate[] = options.candidates ?? [
    {
      providerKey: 'acc-ghtk-road:svc-ghtk-road',
      serviceId: '00001210-0000-4000-8000-000000000002',
      carrierId: '00001200-0000-4000-8000-000000000002',
      carrierCode: 'GHTK',
    },
    {
      providerKey: 'acc-ghn-2:svc-ghn-2',
      serviceId: '00001210-0000-4000-8000-000000000001',
      carrierId: '00001200-0000-4000-8000-000000000001',
      carrierCode: 'GHN',
    },
  ];
  return TIERS.map((tier) => ({
    tier,
    selection:
      options.orderedRuleTier === tier ? 'ORDERED_RULE' : 'RANK_BY_TIER',
    candidates,
  }));
}

export function makeProjectedChild(
  overrides: Partial<ProjectedOrderChild> = {},
): ProjectedOrderChild {
  return {
    fulfillmentOrderId: '00001050-0000-4000-8000-000000000001',
    sequenceNo: 1,
    warehouseId: SYNTHETIC_WAREHOUSE_PRIMARY_ID,
    warehouseCode: 'HCM-01',
    warehouseName: 'Kho Thủ Đức',
    warehouseActive: true,
    status: 'PACKED',
    version: 1,
    codVnd: '200000',
    itemQty: 1,
    itemValueVnd: '200000',
    packing: {
      id: '00001280-0000-4000-8000-000000000001',
      version: 1,
      packedAt: '2026-11-28T03:00:00.000Z',
      contentVerifiedAt: '2026-11-28T03:00:00.000Z',
      actualWeightG: 500,
      actualLengthCm: 20,
      actualWidthCm: 15,
      actualHeightCm: 10,
    },
    outboundShipment: {
      hasConfirmed: false,
      hasPending: false,
      fingerprint: '',
    },
    recordedFreight: null,
    ...overrides,
  };
}

export function makeOrderFreightState(
  overrides: Partial<ProjectedSellerOrder> = {},
): ProjectedSellerOrder {
  return {
    orderId: '00001030-0000-4000-8000-000000000001',
    kind: 'SALES',
    status: 'RECEIVED',
    version: 1,
    deliveryTier: 'ECONOMY',
    toProvinceCode: '01',
    toWardCode: '01001',
    toDistrictCode: null,
    collectionMode: 'DIRECT',
    codAmountVnd: '200000',
    customerShippingFeeVnd: '0',
    shippingFeePayer: 'SENDER',
    declaredValueVnd: '200000',
    totalItemQty: 1,
    sourceRevision: 'rev-default-v1',
    eligibleWarehouseIds: [
      SYNTHETIC_WAREHOUSE_PRIMARY_ID,
      SYNTHETIC_WAREHOUSE_ZERO_STOCK_ID,
    ],
    children: [],
    ...overrides,
  };
}

export interface MixedSelectionFixture {
  readonly orders: readonly ProjectedSellerOrder[];
  readonly expectedCarrierCalls: number;
  readonly expectedRecordedRows: number;
  readonly expectedStatusOrderIds: readonly string[];
  readonly expectedBulkOrderIds: readonly string[];
}

/**
 * Canonical P3 fixture set covering:
 * - 1 direct unallocated order
 * - 50 order IDs for batched status/lookup
 * - 1 fallback recorded fee (35000 VND, 0 carrier calls)
 * - 1/2 split parcel (parcel 1 recorded 20000 VND, parcel 2 needs lookup -> 1 carrier call)
 * - an order whose state transitions to CONFIRMED mid-lookup
 * - a foreign-tenant Owner order ID (must return NOT_FOUND, 0 carrier calls)
 */
export function makeMixedSelection(): MixedSelectionFixture {
  const directUnallocated = makeOrderFreightState({
    orderId: '00001030-0000-4000-8000-000000000001',
    collectionMode: 'DIRECT',
    children: [],
  });
  const fallbackRecorded = makeOrderFreightState({
    orderId: '00001030-0000-4000-8000-000000000002',
    status: 'DISPATCHED',
    version: 4,
    sourceRevision: 'rev-dh02-v4',
    children: [
      makeProjectedChild({
        fulfillmentOrderId: '00001050-0000-4000-8000-000000000001',
        outboundShipment: {
          hasConfirmed: true,
          hasPending: false,
          fingerprint: 's1:CONFIRMED:2:TRACK-FALLBACK',
        },
        recordedFreight: {
          billableEventId: '00001295-0000-4000-8000-000000000001',
          amountVnd: '35000',
          recordedAt: '2026-11-28T03:10:00.000Z',
        },
      }),
    ],
  });
  const halfRecordedSplit = makeOrderFreightState({
    orderId: '00001030-0000-4000-8000-000000000003',
    status: 'PARTIALLY_DELIVERED',
    version: 3,
    sourceRevision: 'rev-dh03-v3',
    declaredValueVnd: '300000',
    codAmountVnd: '300000',
    children: [
      makeProjectedChild({
        fulfillmentOrderId: '00001050-0000-4000-8000-000000000002',
        sequenceNo: 1,
        codVnd: '150000',
        itemValueVnd: '150000',
        outboundShipment: {
          hasConfirmed: true,
          hasPending: false,
          fingerprint: 's2:CONFIRMED:1:TRACK-1',
        },
        recordedFreight: {
          billableEventId: '00001295-0000-4000-8000-000000000002',
          amountVnd: '20000',
          recordedAt: '2026-11-28T03:12:00.000Z',
        },
      }),
      makeProjectedChild({
        fulfillmentOrderId: '00001050-0000-4000-8000-000000000003',
        sequenceNo: 2,
        codVnd: '150000',
        itemValueVnd: '150000',
        status: 'ALLOCATED',
        packing: null,
      }),
    ],
  });
  const midFlightConfirming = makeOrderFreightState({
    orderId: '00001030-0000-4000-8000-000000000005',
    status: 'ALLOCATED',
    version: 2,
    sourceRevision: 'rev-dh05-v2',
    children: [
      makeProjectedChild({
        fulfillmentOrderId: '00001050-0000-4000-8000-000000000005',
        status: 'PACKED',
      }),
    ],
  });
  const fiftyOrderIds = Array.from({ length: 50 }, (_, index) => {
    const suffix = String(index + 1).padStart(12, '0');
    return `00001030-0000-4000-8000-${suffix}`;
  });
  const foreignOrderId = '00001030-9999-4000-8000-000000000099';
  return {
    orders: [
      directUnallocated,
      fallbackRecorded,
      halfRecordedSplit,
      midFlightConfirming,
    ],
    expectedCarrierCalls: 3, // directUnallocated (1) + halfRecordedSplit parcel 2 (1) + midFlightConfirming (1); fallbackRecorded = 0!
    expectedRecordedRows: 2,
    expectedStatusOrderIds: fiftyOrderIds,
    expectedBulkOrderIds: [
      directUnallocated.orderId,
      fallbackRecorded.orderId,
      halfRecordedSplit.orderId,
      midFlightConfirming.orderId,
      foreignOrderId,
    ],
  };
}

export function makeRecordedOrderRow(
  orderId: string,
  amountVnd: string,
): OrderFreightRow {
  return {
    orderId,
    state: 'VISIBLE',
    orderVersion: 2,
    sourceRevision: `rev-${orderId.slice(-4)}`,
    asOf: '2026-11-28T03:35:00.000Z',
    parcelCount: 1,
    recorded: { count: 1, subtotalVnd: amountVnd },
    estimated: { count: 0, subtotalVnd: null },
    parcels: [
      {
        fulfillmentOrderId: '00001050-0000-4000-8000-000000000001',
        freight: {
          state: 'RECORDED',
          amountVnd,
          recordedAt: '2026-11-28T03:10:00.000Z',
        },
      },
    ],
  };
}
