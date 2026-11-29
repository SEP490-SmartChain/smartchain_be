import { ApplicationError } from '@orca/shared';

import {
  TIERS,
  type CarrierAnswer,
  type EstimateInput,
  type Origin,
  type QuoteCandidate,
  type TierCandidates,
} from '../shared/entities';
import {
  CarrierPreviewPort,
  EstimateDirectoryPort,
  EstimateLimitPort,
  OriginScopePort,
} from '../shared/ports';
import {
  makeActorScope,
  makeCarrierAnswers,
  makeOrigin,
  makeQuoteInput,
  makeTierCandidatesFixture,
} from '../shared/test-fixtures';
import { SellerQuoteService } from './seller-quote.service';

function createHarness(
  options: {
    readonly origins?: {
      require?: jest.Mock<Promise<Origin>, [unknown, string]>;
    };
    readonly directory?: readonly TierCandidates[];
    readonly answers?: Readonly<Record<string, CarrierAnswer>>;
    readonly askOverride?: (
      candidate: QuoteCandidate,
      input: EstimateInput,
    ) => Promise<CarrierAnswer>;
    readonly limitConsume?: jest.Mock<Promise<void>, [unknown, number?]>;
  } = {},
) {
  const origin = makeOrigin();
  const requireOrigin =
    options.origins?.require ?? jest.fn().mockResolvedValue(origin);
  const originsPort: OriginScopePort = {
    list: jest.fn().mockResolvedValue([origin]),
    require: requireOrigin,
  };

  const tierCandidates = options.directory ?? makeTierCandidatesFixture();
  const directoryPort: EstimateDirectoryPort = {
    eligible: jest.fn().mockResolvedValue(tierCandidates),
  };

  const answersMap = options.answers ?? makeCarrierAnswers();
  const askMock = jest.fn(
    async (
      _actor: unknown,
      input: EstimateInput,
      candidate: QuoteCandidate,
    ): Promise<CarrierAnswer> => {
      if (options.askOverride) {
        return options.askOverride(candidate, input);
      }
      return (
        answersMap[candidate.providerKey] ?? {
          kind: 'FAILED',
          reason: 'NO_QUOTE',
        }
      );
    },
  );
  const carrierPreviewPort: CarrierPreviewPort = {
    ask: askMock,
  };

  const consumeMock =
    options.limitConsume ?? jest.fn().mockResolvedValue(undefined);
  const limitPort: EstimateLimitPort = {
    consume: consumeMock,
  };

  const service = new SellerQuoteService(
    originsPort,
    directoryPort,
    carrierPreviewPort,
    limitPort,
  );

  return {
    service,
    requireOrigin,
    directoryPort,
    askMock,
    consumeMock,
  };
}

describe('SellerQuoteService (C03 A2 pricing matrix)', () => {
  it('exposes all eligible carrier alternatives in dispatch review tier order', async () => {
    const actor = makeActorScope();
    const input = makeQuoteInput();
    const h = createHarness();
    const economy = await h.service.dispatchOptions(actor, input, 'ECONOMY');
    const express = await h.service.dispatchOptions(actor, input, 'EXPRESS');

    expect(economy).toMatchObject({
      options: [
        { carrierName: 'GHTK', purchaseVnd: '32000' },
        { carrierName: 'GHN', purchaseVnd: '35000' },
      ],
    });
    expect(express).toMatchObject({
      options: [
        { carrierName: 'GHN', purchaseVnd: '35000' },
        { carrierName: 'GHTK', purchaseVnd: '32000' },
      ],
    });
    expect(h.askMock).toHaveBeenCalledTimes(4);
  });

  it('adds the Admin-configured freight markup once on estimate and quoteTier while leaving unavailable tiers untouched', async () => {
    const actor = makeActorScope();
    const input = makeQuoteInput();
    const origin = makeOrigin();
    const markupReader = {
      forSeller: jest.fn().mockResolvedValue({ markupVnd: '5000', version: 1 }),
    };
    const service = new SellerQuoteService(
      {
        list: jest.fn().mockResolvedValue([origin]),
        require: jest.fn().mockResolvedValue(origin),
      },
      { eligible: jest.fn().mockResolvedValue(makeTierCandidatesFixture()) },
      {
        ask: jest.fn(
          async (_actor, _input, candidate): Promise<CarrierAnswer> =>
            candidate.providerKey === 'acc-ghtk-road:svc-ghtk-road'
              ? { kind: 'PRICED', amountVnd: '20000', deliveryDays: null }
              : { kind: 'FAILED', reason: 'UNSERVICEABLE' },
        ),
      },
      { consume: jest.fn().mockResolvedValue(undefined) },
      markupReader as never,
    );

    const estimated = await service.estimate(actor, input);
    expect(estimated.tiers[0]).toEqual({
      tier: 'ECONOMY',
      status: 'QUOTED',
      amountVnd: '25000',
      deliveryDays: null,
    });
    expect(estimated.tiers[1]).toEqual({
      tier: 'BALANCED',
      status: 'UNAVAILABLE',
      reason: 'ETA_UNAVAILABLE',
    });
    expect(estimated.tiers[2]).toEqual({
      tier: 'EXPRESS',
      status: 'UNAVAILABLE',
      reason: 'ETA_UNAVAILABLE',
    });

    const single = await service.quoteTier(actor, input, 'ECONOMY');
    expect(single.result).toEqual({
      tier: 'ECONOMY',
      status: 'QUOTED',
      amountVnd: '25000',
      deliveryDays: null,
    });
    expect(markupReader.forSeller).toHaveBeenCalledTimes(2);
  });

  it('keeps Admin rule priority first while exposing all other active priced carriers in dispatchOptions', async () => {
    const actor = makeActorScope();
    const input = makeQuoteInput();
    const ruleCandidates: readonly QuoteCandidate[] = [
      {
        providerKey: 'acc-ghn-2:svc-ghn-2',
        serviceId: 'svc-ghn-2',
        carrierId: 'carrier-ghn',
        carrierCode: 'GHN',
        serviceName: 'GHN Standard',
      },
      {
        providerKey: 'acc-ghtk-road:svc-ghtk-road',
        serviceId: 'svc-ghtk-road',
        carrierId: 'carrier-ghtk',
        carrierCode: 'GHTK',
        serviceName: 'GHTK Road',
      },
    ];
    const h = createHarness({
      directory: [
        {
          tier: 'EXPRESS',
          selection: 'ORDERED_RULE',
          candidates: ruleCandidates,
          preferredServiceIds: ['svc-ghn-2'],
        },
      ],
      answers: {
        'acc-ghn-2:svc-ghn-2': {
          kind: 'PRICED',
          amountVnd: '35000',
          deliveryDays: 1,
        },
        'acc-ghtk-road:svc-ghtk-road': {
          kind: 'PRICED',
          amountVnd: '22000',
          deliveryDays: null,
        },
      },
    });

    const result = await h.service.dispatchOptions(actor, input, 'EXPRESS');
    expect(h.directoryPort.eligible).toHaveBeenCalledWith(actor, input, {
      includeAllEligible: true,
    });
    expect(result).toEqual({
      options: [
        {
          carrierId: 'carrier-ghn',
          carrierName: 'GHN',
          serviceId: 'svc-ghn-2',
          serviceName: 'GHN Standard',
          purchaseVnd: '35000',
        },
        {
          carrierId: 'carrier-ghtk',
          carrierName: 'GHTK',
          serviceId: 'svc-ghtk-road',
          serviceName: 'GHTK Road',
          purchaseVnd: '22000',
        },
      ],
    });
  });

  it('deduplicates providerKey calls across all three tiers and preserves ECONOMY/BALANCED/EXPRESS order', async () => {
    const h = createHarness();
    const result = await h.service.estimate(makeActorScope(), makeQuoteInput());

    expect(result.basis).toBe('ONE_PARCEL_ASSUMPTION');
    expect(h.consumeMock).toHaveBeenCalledWith(expect.any(Object), 1);
    expect(h.askMock).toHaveBeenCalledTimes(2);
    expect(result.tiers.map((t) => t.tier)).toEqual([...TIERS]);
    expect(result.tiers[0]).toEqual({
      tier: 'ECONOMY',
      status: 'QUOTED',
      amountVnd: '32000',
      deliveryDays: 3,
    });
    expect(result.tiers[1]).toEqual({
      tier: 'BALANCED',
      status: 'QUOTED',
      amountVnd: '32000',
      deliveryDays: 3,
    });
    expect(result.tiers[2]).toEqual({
      tier: 'EXPRESS',
      status: 'QUOTED',
      amountVnd: '35000',
      deliveryDays: 1,
    });
  });

  it('ORDERED_RULE preserves primary rule carrier even when fallback is cheaper, and falls back only on failure', async () => {
    const orderedCandidates: readonly QuoteCandidate[] = [
      {
        providerKey: 'acc-ghn-2:svc-ghn-2',
        serviceId: 'svc-primary',
        carrierId: 'carrier-ghn',
        carrierCode: 'GHN',
      },
      {
        providerKey: 'acc-ghtk-road:svc-ghtk-road',
        serviceId: 'svc-fallback',
        carrierId: 'carrier-ghtk',
        carrierCode: 'GHTK',
      },
    ];
    const hPrimaryOk = createHarness({
      directory: [
        {
          tier: 'BALANCED',
          selection: 'ORDERED_RULE',
          candidates: orderedCandidates,
        },
      ],
      answers: {
        'acc-ghn-2:svc-ghn-2': {
          kind: 'PRICED',
          amountVnd: '41000',
          deliveryDays: 2,
        },
        'acc-ghtk-road:svc-ghtk-road': {
          kind: 'PRICED',
          amountVnd: '29000',
          deliveryDays: 2,
        },
      },
    });
    const res1 = await hPrimaryOk.service.estimate(
      makeActorScope(),
      makeQuoteInput(),
    );
    expect(res1.tiers[1]).toEqual({
      tier: 'BALANCED',
      status: 'QUOTED',
      amountVnd: '41000',
      deliveryDays: 2,
    });

    const hPrimaryTimeout = createHarness({
      directory: [
        {
          tier: 'BALANCED',
          selection: 'ORDERED_RULE',
          candidates: orderedCandidates,
        },
      ],
      answers: {
        'acc-ghn-2:svc-ghn-2': { kind: 'FAILED', reason: 'TEMPORARY' },
        'acc-ghtk-road:svc-ghtk-road': {
          kind: 'PRICED',
          amountVnd: '29000',
          deliveryDays: null,
        },
      },
    });
    const res2 = await hPrimaryTimeout.service.estimate(
      makeActorScope(),
      makeQuoteInput(),
    );
    // Rule fallback still succeeds even without deliveryDays.
    expect(res2.tiers[1]).toEqual({
      tier: 'BALANCED',
      status: 'QUOTED',
      amountVnd: '29000',
      deliveryDays: null,
    });
  });

  it('rejects null deliveryDays on RANK_BY_TIER for EXPRESS/BALANCED with ETA_UNAVAILABLE while ECONOMY still quotes', async () => {
    const h = createHarness({
      answers: {
        'acc-ghn-2:svc-ghn-2': {
          kind: 'PRICED',
          amountVnd: '32000',
          deliveryDays: null,
        },
        'acc-ghtk-road:svc-ghtk-road': {
          kind: 'PRICED',
          amountVnd: '32000',
          deliveryDays: null,
        },
      },
    });
    const res = await h.service.estimate(makeActorScope(), makeQuoteInput());
    expect(res.tiers[0]).toEqual({
      tier: 'ECONOMY',
      status: 'QUOTED',
      amountVnd: '32000',
      deliveryDays: null,
    });
    expect(res.tiers[1]).toEqual({
      tier: 'BALANCED',
      status: 'UNAVAILABLE',
      reason: 'ETA_UNAVAILABLE',
    });
    expect(res.tiers[2]).toEqual({
      tier: 'EXPRESS',
      status: 'UNAVAILABLE',
      reason: 'ETA_UNAVAILABLE',
    });
  });

  it('keeps deterministic tie-break when 3 carrier quotes share the same amount and ETA', async () => {
    const tiedCandidates: readonly QuoteCandidate[] = [
      {
        providerKey: 'p-z',
        serviceId: 'svc-z',
        carrierId: 'carrier-z',
      },
      {
        providerKey: 'p-a',
        serviceId: 'svc-a',
        carrierId: 'carrier-a',
      },
      {
        providerKey: 'p-m',
        serviceId: 'svc-m',
        carrierId: 'carrier-m',
      },
    ];
    const h = createHarness({
      directory: TIERS.map((tier) => ({
        tier,
        selection: 'RANK_BY_TIER',
        candidates: tiedCandidates,
      })),
      answers: {
        'p-z': { kind: 'PRICED', amountVnd: '32000', deliveryDays: 2 },
        'p-a': { kind: 'PRICED', amountVnd: '32000', deliveryDays: 2 },
        'p-m': { kind: 'PRICED', amountVnd: '32000', deliveryDays: 2 },
      },
    });
    const res = await h.service.estimate(makeActorScope(), makeQuoteInput());
    expect(h.askMock).toHaveBeenCalledTimes(3);
    expect(
      res.tiers.every((t) => t.status === 'QUOTED' && t.amountVnd === '32000'),
    ).toBe(true);
  });

  it('keeps partial availability when one carrier times out and another succeeds', async () => {
    const h = createHarness({
      askOverride: async (candidate) => {
        if (candidate.carrierCode === 'GHN') {
          throw new Error('socket timeout');
        }
        return { kind: 'PRICED', amountVnd: '32000', deliveryDays: 3 };
      },
    });
    const res = await h.service.estimate(makeActorScope(), makeQuoteInput());
    expect(res.tiers[0]).toEqual({
      tier: 'ECONOMY',
      status: 'QUOTED',
      amountVnd: '32000',
      deliveryDays: 3,
    });
  });

  it('throws 503 FREIGHT_ESTIMATE.TEMPORARILY_UNAVAILABLE when every attempted carrier fails temporarily', async () => {
    const h = createHarness({
      answers: {
        'acc-ghn-2:svc-ghn-2': { kind: 'FAILED', reason: 'TEMPORARY' },
        'acc-ghtk-road:svc-ghtk-road': { kind: 'FAILED', reason: 'TEMPORARY' },
      },
    });
    await expect(
      h.service.estimate(makeActorScope(), makeQuoteInput()),
    ).rejects.toMatchObject({
      category: 'DEPENDENCY_UNAVAILABLE',
      code: 'FREIGHT_ESTIMATE.TEMPORARILY_UNAVAILABLE',
    });
  });

  it('rejects 0 VND carrier quotes and distinguishes ADDRESS_UNMAPPED from TEMPORARY outage', async () => {
    const h = createHarness({
      answers: {
        'acc-ghn-2:svc-ghn-2': {
          kind: 'PRICED',
          amountVnd: '0',
          deliveryDays: 2,
        },
        'acc-ghtk-road:svc-ghtk-road': {
          kind: 'FAILED',
          reason: 'ADDRESS_UNMAPPED',
        },
      },
    });
    const res = await h.service.estimate(makeActorScope(), makeQuoteInput());
    expect(res.tiers[0]).toEqual({
      tier: 'ECONOMY',
      status: 'UNAVAILABLE',
      reason: 'ADDRESS_UNMAPPED',
    });
  });

  it('skips carrier calls and returns UNSERVICEABLE when parcel exceeds service limits', async () => {
    const limitedCandidates: readonly QuoteCandidate[] = [
      {
        providerKey: 'acc-ghn-2:svc-ghn-2',
        serviceId: 'svc-small',
        carrierId: 'carrier-ghn',
        maxWeightG: 300,
        maxDimensionSumCm: 30,
      },
    ];
    const h = createHarness({
      directory: TIERS.map((tier) => ({
        tier,
        selection: 'RANK_BY_TIER',
        candidates: limitedCandidates,
      })),
    });
    const res = await h.service.estimate(
      makeActorScope(),
      makeQuoteInput({
        parcel: {
          weightG: 500,
          lengthCm: 20,
          widthCm: 15,
          heightCm: 10,
          itemCount: 1,
        },
      }),
    );
    expect(h.askMock).not.toHaveBeenCalled();
    expect(res.tiers).toEqual([
      { tier: 'ECONOMY', status: 'UNAVAILABLE', reason: 'UNSERVICEABLE' },
      { tier: 'BALANCED', status: 'UNAVAILABLE', reason: 'UNSERVICEABLE' },
      { tier: 'EXPRESS', status: 'UNAVAILABLE', reason: 'UNSERVICEABLE' },
    ]);
  });

  it('does not consume rate-limit quota if origin verification rejects', async () => {
    const h = createHarness({
      origins: {
        require: jest.fn().mockRejectedValue(
          new ApplicationError({
            category: 'NOT_FOUND',
            code: 'FREIGHT_ESTIMATE.ORIGIN_NOT_FOUND',
            message: 'Warehouse unavailable',
          }),
        ),
      },
    });
    await expect(
      h.service.estimate(makeActorScope(), makeQuoteInput()),
    ).rejects.toMatchObject({ category: 'NOT_FOUND' });
    expect(h.consumeMock).not.toHaveBeenCalled();
    expect(h.askMock).not.toHaveBeenCalled();
  });

  it('quotes a single tier for P3 parcel lookup with bounded work', async () => {
    const h = createHarness();
    const res = await h.service.quoteTier(
      makeActorScope(),
      makeQuoteInput(),
      'ECONOMY',
    );
    expect(h.consumeMock).not.toHaveBeenCalled();
    expect(res.result).toEqual({
      tier: 'ECONOMY',
      status: 'QUOTED',
      amountVnd: '32000',
      deliveryDays: 3,
    });
  });
});
