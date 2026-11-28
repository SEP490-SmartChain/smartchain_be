import type {
  CarrierAnswer,
  EstimateInput,
  EstimateResult,
  OrderFreightRow,
  OrderLookupItem,
  Origin,
  ProjectedSellerOrder,
  QuoteActor,
  QuoteCandidate,
  Tier,
  TierCandidates,
  TierResult,
} from './entities';

export abstract class OriginScopePort {
  abstract list(actor: QuoteActor): Promise<Origin[]>;
  abstract require(actor: QuoteActor, warehouseId: string): Promise<Origin>;
}

export abstract class SellerQuotePort {
  abstract estimate(
    actor: QuoteActor,
    input: EstimateInput,
  ): Promise<EstimateResult>;
}

export abstract class OrderParcelQuotePort {
  abstract quoteTier(
    actor: QuoteActor,
    input: EstimateInput,
    tier: Tier,
  ): Promise<{
    readonly origin: Origin;
    readonly quotedAt: string;
    readonly refreshAfter: string;
    readonly result: TierResult;
  }>;
}

export abstract class EstimateDirectoryPort {
  abstract eligible(
    actor: QuoteActor,
    input: EstimateInput,
    options?: { readonly includeAllEligible?: boolean },
  ): Promise<readonly TierCandidates[]>;
}

export abstract class CarrierPreviewPort {
  abstract ask(
    actor: QuoteActor,
    input: EstimateInput,
    candidate: QuoteCandidate,
  ): Promise<CarrierAnswer>;
}

export abstract class EstimateLimitPort {
  abstract consume(actor: QuoteActor, units?: number): Promise<void>;
}

export abstract class OrderFreightPort {
  abstract status(
    actor: QuoteActor,
    orderIds: readonly string[],
    includeDispatchReview?: boolean,
  ): Promise<readonly OrderFreightRow[]>;
  abstract lookup(
    actor: QuoteActor,
    items: readonly OrderLookupItem[],
    includeDispatchReview?: boolean,
  ): Promise<readonly OrderFreightRow[]>;
}

export abstract class OrderFreightProjectionPort {
  abstract project(
    actor: QuoteActor,
    orderIds: readonly string[],
    includeDispatchReview?: boolean,
  ): Promise<readonly ProjectedSellerOrder[]>;
}
