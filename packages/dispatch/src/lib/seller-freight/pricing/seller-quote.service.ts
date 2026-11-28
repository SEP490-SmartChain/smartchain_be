import { Injectable } from '@nestjs/common';
import { ApplicationError } from '@orca/shared';

import {
  SELLER_QUOTE_REFRESH_WINDOW_MS,
  TIERS,
  type EstimateInput,
  type EstimateResult,
  type Origin,
  type QuoteActor,
  type QuoteCandidate,
  type Tier,
  type TierCandidates,
  type TierResult,
} from '../shared/entities';
import {
  CarrierPreviewPort,
  EstimateDirectoryPort,
  EstimateLimitPort,
  OrderParcelQuotePort,
  OriginScopePort,
  SellerQuotePort,
} from '../shared/ports';
import {
  candidateMatchesParcel,
  evaluateTierCandidates,
  isValidEstimateInput,
  normalizeCarrierAnswer,
  type NormalizedCarrierAnswer,
} from './tier-quote-evaluator';

const MAX_PROVIDER_CONCURRENCY = 4;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item !== undefined) {
        results[current] = await worker(item);
      }
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

@Injectable()
export class SellerQuoteService
  implements SellerQuotePort, OrderParcelQuotePort
{
  constructor(
    private readonly origins: OriginScopePort,
    private readonly directory: EstimateDirectoryPort,
    private readonly carrierPreview: CarrierPreviewPort,
    private readonly limiter: EstimateLimitPort,
  ) {}

  async estimate(
    actor: QuoteActor,
    input: EstimateInput,
  ): Promise<EstimateResult> {
    this.assertValidInput(input);

    const origin = await this.origins.require(actor, input.originWarehouseId);
    await this.limiter.consume(actor, 1);

    const allTierCandidates = await this.directory.eligible(actor, input);
    const candidatesByTier = this.indexTierCandidates(allTierCandidates);
    const answers = await this.fetchDeduplicatedAnswers(
      actor,
      input,
      TIERS.map((tier) => candidatesByTier[tier]),
    );

    const evalEco = evaluateTierCandidates(
      candidatesByTier.ECONOMY,
      answers,
      input.parcel,
    );
    const evalBal = evaluateTierCandidates(
      candidatesByTier.BALANCED,
      answers,
      input.parcel,
    );
    const evalExp = evaluateTierCandidates(
      candidatesByTier.EXPRESS,
      answers,
      input.parcel,
    );
    const evaluated = [evalEco, evalBal, evalExp] as const;
    const tuple = [evalEco.result, evalBal.result, evalExp.result] as const;

    const attemptedTotal = evaluated.reduce(
      (sum, item) => sum + item.attemptedCount,
      0,
    );
    const anyNonTemporaryFailure = evaluated.some(
      (item) => item.hadNonTemporaryFailure,
    );
    const allUnavailable = tuple.every((item) => item.status === 'UNAVAILABLE');
    const allTemporaryReason = tuple.every(
      (item) => item.status === 'UNAVAILABLE' && item.reason === 'TEMPORARY',
    );

    if (
      allUnavailable &&
      attemptedTotal > 0 &&
      (!anyNonTemporaryFailure || allTemporaryReason) &&
      this.allAttemptedFailedTemporarily(answers)
    ) {
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'FREIGHT_ESTIMATE.TEMPORARILY_UNAVAILABLE',
        message: 'Carrier quote providers are temporarily unavailable',
        retryable: true,
      });
    }

    const nowMs = Date.now();
    return {
      basis: 'ONE_PARCEL_ASSUMPTION',
      origin,
      input,
      quotedAt: new Date(nowMs).toISOString(),
      refreshAfter: new Date(
        nowMs + SELLER_QUOTE_REFRESH_WINDOW_MS,
      ).toISOString(),
      tiers: tuple,
    };
  }

  async quoteTier(
    actor: QuoteActor,
    input: EstimateInput,
    tier: Tier,
  ): Promise<{
    readonly origin: Origin;
    readonly quotedAt: string;
    readonly refreshAfter: string;
    readonly result: TierResult;
  }> {
    this.assertValidInput(input);

    const origin = await this.origins.require(actor, input.originWarehouseId);
    const allTierCandidates = await this.directory.eligible(actor, input);
    const candidatesByTier = this.indexTierCandidates(allTierCandidates);
    const selectedTier = candidatesByTier[tier];
    const answers = await this.fetchDeduplicatedAnswers(actor, input, [
      selectedTier,
    ]);
    const evaluated = evaluateTierCandidates(
      selectedTier,
      answers,
      input.parcel,
    );

    const nowMs = Date.now();
    return {
      origin,
      quotedAt: new Date(nowMs).toISOString(),
      refreshAfter: new Date(
        nowMs + SELLER_QUOTE_REFRESH_WINDOW_MS,
      ).toISOString(),
      result: evaluated.result,
    };
  }

  private assertValidInput(input: EstimateInput): void {
    if (!isValidEstimateInput(input)) {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'FREIGHT_ESTIMATE.INVALID_INPUT',
        message: 'Invalid freight estimate input',
      });
    }
  }

  private indexTierCandidates(
    tierCandidates: readonly TierCandidates[],
  ): Record<Tier, TierCandidates> {
    const empty = (tier: Tier): TierCandidates => ({
      tier,
      selection: 'RANK_BY_TIER',
      candidates: [],
    });
    const map: Record<Tier, TierCandidates> = {
      ECONOMY: empty('ECONOMY'),
      BALANCED: empty('BALANCED'),
      EXPRESS: empty('EXPRESS'),
    };
    for (const entry of tierCandidates) {
      map[entry.tier] = entry;
    }
    return map;
  }

  private async fetchDeduplicatedAnswers(
    actor: QuoteActor,
    input: EstimateInput,
    tierGroups: readonly TierCandidates[],
  ): Promise<ReadonlyMap<string, NormalizedCarrierAnswer>> {
    const uniqueCandidates = new Map<string, QuoteCandidate>();
    for (const group of tierGroups) {
      for (const candidate of group.candidates) {
        if (!candidateMatchesParcel(candidate, input.parcel)) {
          continue;
        }
        if (!uniqueCandidates.has(candidate.providerKey)) {
          uniqueCandidates.set(candidate.providerKey, candidate);
        }
      }
    }

    const candidates = [...uniqueCandidates.values()];
    const entries = await mapWithConcurrency(
      candidates,
      MAX_PROVIDER_CONCURRENCY,
      async (candidate) => {
        try {
          const raw = await this.carrierPreview.ask(actor, input, candidate);
          return [
            candidate.providerKey,
            normalizeCarrierAnswer(candidate, raw),
          ] as const;
        } catch {
          return [
            candidate.providerKey,
            { kind: 'FAILED', reason: 'TEMPORARY' } as const,
          ] as const;
        }
      },
    );

    return new Map(entries);
  }

  private allAttemptedFailedTemporarily(
    answers: ReadonlyMap<string, NormalizedCarrierAnswer>,
  ): boolean {
    if (answers.size === 0) {
      return false;
    }
    for (const answer of answers.values()) {
      if (answer.kind !== 'FAILED' || answer.reason !== 'TEMPORARY') {
        return false;
      }
    }
    return true;
  }
}
