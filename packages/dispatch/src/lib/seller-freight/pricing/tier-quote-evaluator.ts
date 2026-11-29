import {
  orderQuotesByRule,
  rankCarrierQuotes,
  type RankableQuote,
} from '../../domain/carrier-quote-ranking';
import type {
  CarrierAnswer,
  EstimateInput,
  ParcelDimensions,
  QuoteCandidate,
  QuoteReason,
  TierCandidates,
  TierResult,
} from '../shared/entities';

export interface PricedCandidateQuote extends RankableQuote {
  readonly serviceId: string;
  readonly amountVnd: string;
}

export type NormalizedCarrierAnswer =
  | {
      readonly kind: 'PRICED';
      readonly carrierId: string;
      readonly serviceId: string;
      readonly priceVnd: number;
      readonly amountVnd: string;
      readonly deliveryDays: number | null;
    }
  | {
      readonly kind: 'FAILED';
      readonly reason: QuoteReason;
    };

export interface EvaluatedTierOutcome {
  readonly result: TierResult;
  readonly attemptedCount: number;
  readonly hadNonTemporaryFailure: boolean;
  readonly options?: readonly PricedCandidateQuote[];
}

const MONEY_STRING_REGEX = /^(0|[1-9]\d{0,11})$/;

export function parseValidQuoteAmountVnd(amountVnd: string): number | null {
  if (!MONEY_STRING_REGEX.test(amountVnd) || amountVnd === '0') {
    return null;
  }
  const parsed = Number(amountVnd);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function isValidInputVnd(amountVnd: string): boolean {
  return MONEY_STRING_REGEX.test(amountVnd);
}

export function isValidParcelDimensions(parcel: ParcelDimensions): boolean {
  return (
    Number.isSafeInteger(parcel.weightG) &&
    parcel.weightG >= 1 &&
    parcel.weightG <= 1_000_000 &&
    Number.isSafeInteger(parcel.lengthCm) &&
    parcel.lengthCm >= 1 &&
    parcel.lengthCm <= 1_000 &&
    Number.isSafeInteger(parcel.widthCm) &&
    parcel.widthCm >= 1 &&
    parcel.widthCm <= 1_000 &&
    Number.isSafeInteger(parcel.heightCm) &&
    parcel.heightCm >= 1 &&
    parcel.heightCm <= 1_000 &&
    Number.isSafeInteger(parcel.itemCount) &&
    parcel.itemCount >= 1 &&
    parcel.itemCount <= 1_000_000
  );
}

export function isValidEstimateInput(input: EstimateInput): boolean {
  return (
    input.originWarehouseId.trim().length > 0 &&
    input.toProvinceCode.trim().length > 0 &&
    input.toWardCode.trim().length > 0 &&
    isValidParcelDimensions(input.parcel) &&
    isValidInputVnd(input.declaredValueVnd) &&
    isValidInputVnd(input.codVnd)
  );
}

export function candidateMatchesParcel(
  candidate: QuoteCandidate,
  parcel: ParcelDimensions,
): boolean {
  if (candidate.maxWeightG != null && parcel.weightG > candidate.maxWeightG) {
    return false;
  }
  if (
    candidate.maxLengthCm != null &&
    parcel.lengthCm > candidate.maxLengthCm
  ) {
    return false;
  }
  if (candidate.maxWidthCm != null && parcel.widthCm > candidate.maxWidthCm) {
    return false;
  }
  if (
    candidate.maxHeightCm != null &&
    parcel.heightCm > candidate.maxHeightCm
  ) {
    return false;
  }
  if (
    candidate.maxDimensionSumCm != null &&
    parcel.lengthCm + parcel.widthCm + parcel.heightCm >
      candidate.maxDimensionSumCm
  ) {
    return false;
  }
  return true;
}

export function normalizeCarrierAnswer(
  candidate: QuoteCandidate,
  answer: CarrierAnswer,
): NormalizedCarrierAnswer {
  if (answer.kind === 'FAILED') {
    return { kind: 'FAILED', reason: answer.reason };
  }
  const priceVnd = parseValidQuoteAmountVnd(answer.amountVnd);
  if (priceVnd === null) {
    return { kind: 'FAILED', reason: 'NO_QUOTE' };
  }
  if (
    answer.deliveryDays !== null &&
    (!Number.isFinite(answer.deliveryDays) || answer.deliveryDays < 0)
  ) {
    return { kind: 'FAILED', reason: 'ETA_UNAVAILABLE' };
  }
  return {
    kind: 'PRICED',
    carrierId: candidate.carrierId,
    serviceId: candidate.serviceId,
    priceVnd,
    amountVnd: String(priceVnd),
    deliveryDays: answer.deliveryDays,
  };
}

const REASON_PRIORITY: readonly QuoteReason[] = [
  'TEMPORARY',
  'ETA_UNAVAILABLE',
  'ADDRESS_UNMAPPED',
  'UNSERVICEABLE',
  'NO_QUOTE',
];

function selectUnavailableReason(
  reasons: ReadonlySet<QuoteReason>,
): QuoteReason {
  for (const reason of REASON_PRIORITY) {
    if (reasons.has(reason)) {
      return reason;
    }
  }
  return 'NO_QUOTE';
}

export function evaluateTierCandidates(
  tierCandidates: TierCandidates,
  answersByProviderKey: ReadonlyMap<string, NormalizedCarrierAnswer>,
  parcel: ParcelDimensions,
): EvaluatedTierOutcome {
  if (tierCandidates.candidates.length === 0) {
    return {
      result: {
        tier: tierCandidates.tier,
        status: 'UNAVAILABLE',
        reason: 'NO_QUOTE',
      },
      attemptedCount: 0,
      hadNonTemporaryFailure: false,
    };
  }

  const eligibleCandidates: QuoteCandidate[] = [];
  const failureReasons = new Set<QuoteReason>();
  for (const candidate of tierCandidates.candidates) {
    if (candidateMatchesParcel(candidate, parcel)) {
      eligibleCandidates.push(candidate);
    } else {
      failureReasons.add('UNSERVICEABLE');
    }
  }

  if (eligibleCandidates.length === 0) {
    return {
      result: {
        tier: tierCandidates.tier,
        status: 'UNAVAILABLE',
        reason: 'UNSERVICEABLE',
      },
      attemptedCount: 0,
      hadNonTemporaryFailure: true,
    };
  }

  const pricedQuotes: PricedCandidateQuote[] = [];
  let attemptedCount = 0;
  let hadNonTemporaryFailure = failureReasons.size > 0;

  for (const candidate of eligibleCandidates) {
    const answer = answersByProviderKey.get(candidate.providerKey);
    if (!answer) {
      continue;
    }
    attemptedCount += 1;
    if (answer.kind === 'FAILED') {
      failureReasons.add(answer.reason);
      if (answer.reason !== 'TEMPORARY') {
        hadNonTemporaryFailure = true;
      }
      continue;
    }
    pricedQuotes.push({
      carrierId: candidate.carrierId,
      serviceId: candidate.serviceId,
      priceVnd: answer.priceVnd,
      amountVnd: answer.amountVnd,
      deliveryDays: answer.deliveryDays,
    });
  }

  let ranked: readonly PricedCandidateQuote[];
  if (tierCandidates.selection === 'ORDERED_RULE') {
    ranked = orderQuotesByRule(
      pricedQuotes,
      eligibleCandidates.map((candidate) => candidate.serviceId),
      (quote) => quote.serviceId,
    );
  } else {
    const deterministicallySortedInput = [...pricedQuotes].sort(
      (a, b) =>
        a.carrierId.localeCompare(b.carrierId) ||
        a.serviceId.localeCompare(b.serviceId),
    );
    ranked = rankCarrierQuotes(
      deterministicallySortedInput,
      tierCandidates.tier,
    );
    if (ranked.length === 0 && pricedQuotes.length > 0) {
      // BALANCED / EXPRESS require a finite deliveryDays estimate when ranking without a rule.
      failureReasons.add('ETA_UNAVAILABLE');
      hadNonTemporaryFailure = true;
    }
  }

  const selected = ranked[0];
  if (selected) {
    return {
      result: {
        tier: tierCandidates.tier,
        status: 'QUOTED',
        amountVnd: selected.amountVnd,
        deliveryDays: selected.deliveryDays,
      },
      attemptedCount,
      hadNonTemporaryFailure,
      options: ranked,
    };
  }

  return {
    result: {
      tier: tierCandidates.tier,
      status: 'UNAVAILABLE',
      reason: selectUnavailableReason(failureReasons),
    },
    attemptedCount,
    hadNonTemporaryFailure,
  };
}
