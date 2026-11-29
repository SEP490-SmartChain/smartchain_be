import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';

import type {
  CarrierQuoteScenario,
  CarrierRateQuoteService,
  DispatchCarrierDirectory,
} from '@orca/catalog';
import type { OrcaSystemRlsContext } from '@orca/db';
import type { DispatchRuleReader, RuleEngine } from '@orca/rules';
import { ApplicationError } from '@orca/shared';

import {
  CarrierPricingService,
  type CarrierPricingRequest,
} from './carrier-pricing.service';

const tenantId = '00000000-0000-4000-8000-000000000002';
const context: OrcaSystemRlsContext = {
  actorScope: 'SYSTEM',
  systemJob: 'dispatch_booking',
  jobId: '00000000-0000-4000-8000-000000000001',
  tenantId,
  action: 'shipment.read',
};
const ids = {
  ghn: '00000000-0000-4000-8000-0000000000a1',
  ghtk: '00000000-0000-4000-8000-0000000000a2',
  ghnAccount: '00000000-0000-4000-8000-0000000000b1',
  ghtkAccount: '00000000-0000-4000-8000-0000000000b2',
  ghnService: '00000000-0000-4000-8000-0000000000c1',
  ghtkService: '00000000-0000-4000-8000-0000000000c2',
};
const request = (
  override: Partial<CarrierPricingRequest> = {},
): CarrierPricingRequest => ({
  context,
  tenantId,
  warehouseId: '00000000-0000-4000-8000-000000000003',
  environment: 'SANDBOX',
  direction: 'OUTBOUND',
  tier: 'ECONOMY',
  originWardCode: 'W-WAREHOUSE',
  destinationWardCode: 'W-CUSTOMER',
  destinationProvinceCode: '01',
  weightG: 1000,
  lengthCm: 10,
  widthCm: 10,
  heightCm: 10,
  itemCount: 1,
  declaredValueVnd: '200000',
  codVnd: '0',
  ...override,
});

function setup(
  respond: (
    accountId: string,
    scenario: CarrierQuoteScenario,
  ) => Promise<{ quotedPriceVnd: number | null; deliveryDays: number | null }>,
) {
  const scenarios: { accountId: string; scenario: CarrierQuoteScenario }[] = [];
  const directory = {
    accounts: jest.fn(async () => [
      {
        id: ids.ghnAccount,
        carrierId: ids.ghn,
        orcaCarrier: { code: 'GHN' },
      },
      {
        id: ids.ghtkAccount,
        carrierId: ids.ghtk,
        orcaCarrier: { code: 'GHTK' },
      },
    ]),
    services: jest.fn(async () => [
      { id: ids.ghnService, code: '2', carrierId: ids.ghn },
      { id: ids.ghtkService, code: 'ROAD', carrierId: ids.ghtk },
    ]),
  };
  const quotes = {
    quote: jest.fn(
      async (
        _context: unknown,
        accountId: string,
        scenario: CarrierQuoteScenario,
      ) => {
        scenarios.push({ accountId, scenario });
        const quote = await respond(accountId, scenario);
        return { ...quote, isDeliverable: true, feeBreakdown: {} };
      },
    ),
  };
  const rules = { effective: jest.fn(async () => []) };
  const engine = { evaluate: jest.fn(() => null) };
  const service = new CarrierPricingService(
    new ConfigService(),
    directory as unknown as DispatchCarrierDirectory,
    quotes as unknown as CarrierRateQuoteService,
    rules as unknown as DispatchRuleReader,
    engine as unknown as RuleEngine,
  );
  return { service, scenarios, rules, engine };
}

describe('CarrierPricingService.price', () => {
  it('returns the cheaper carrier first with the other carrier as failover', async () => {
    const { service } = setup(async (accountId) => ({
      quotedPriceVnd: accountId === ids.ghnAccount ? 32000 : 27000,
      deliveryDays: 2,
    }));

    const result = await service.price(request());

    expect(
      result.candidates.map((c) => [c.carrierCode, c.purchaseVnd]),
    ).toEqual([
      ['GHTK', '27000'],
      ['GHN', '32000'],
    ]);
    expect(result.candidates[1]).toMatchObject({
      serviceCode: '2',
      rateCardId: null,
      rateCardVersion: null,
    });
  });

  describe('with a matched carrier rule', () => {
    const ruleId = '00000000-0000-4000-8000-0000000000d1';
    function withRule(
      engine: ReturnType<typeof setup>['engine'],
      main: string,
      fallbacks: string[],
    ) {
      engine.evaluate.mockReturnValue({
        ruleId,
        ruleVersion: 3,
        action: { carrierServiceId: main, fallbackServiceIds: fallbacks },
      } as never);
    }

    it('books the rule main service first even when the fallback is cheaper', async () => {
      const { service, engine } = setup(async (accountId) => ({
        quotedPriceVnd: accountId === ids.ghtkAccount ? 35000 : 27000,
        deliveryDays: 2,
      }));
      withRule(engine, ids.ghtkService, [ids.ghnService]);

      const result = await service.price(request());

      expect(
        result.candidates.map((c) => [c.carrierCode, c.purchaseVnd]),
      ).toEqual([
        ['GHTK', '35000'],
        ['GHN', '27000'],
      ]);
      expect(result).toMatchObject({ ruleId, ruleVersion: 3 });
    });

    it('moves to the rule fallback when the main carrier cannot quote', async () => {
      const { service, engine } = setup(async (accountId) => {
        if (accountId === ids.ghtkAccount)
          throw new Error('RATE_QUOTE.GHTK_QUOTE_REJECTED');
        return { quotedPriceVnd: 27000, deliveryDays: 2 };
      });
      withRule(engine, ids.ghtkService, [ids.ghnService]);

      const result = await service.price(request());

      expect(result.candidates.map((c) => c.carrierCode)).toEqual(['GHN']);
    });

    it('keeps the rule order for EXPRESS instead of re-ranking by estimate', async () => {
      const { service, engine } = setup(async (accountId) => ({
        quotedPriceVnd: 30000,
        deliveryDays: accountId === ids.ghnAccount ? 1 : 3,
      }));
      withRule(engine, ids.ghtkService, [ids.ghnService]);

      const result = await service.price(request({ tier: 'EXPRESS' }));

      expect(result.candidates.map((c) => c.carrierCode)).toEqual([
        'GHTK',
        'GHN',
      ]);
    });

    it('never books a carrier the rule does not list', async () => {
      const { service, engine } = setup(async () => ({
        quotedPriceVnd: 27000,
        deliveryDays: 2,
      }));
      withRule(engine, ids.ghtkService, []);

      const result = await service.price(request());

      expect(result.candidates.map((c) => c.carrierCode)).toEqual(['GHTK']);
    });
  });

  it('books another carrier when one carrier API fails', async () => {
    const { service } = setup(async (accountId) => {
      if (accountId === ids.ghtkAccount) throw new Error('GHTK unavailable');
      return { quotedPriceVnd: 32000, deliveryDays: 2 };
    });

    const result = await service.price(request());

    expect(result.candidates.map((c) => c.carrierCode)).toEqual(['GHN']);
  });

  it('rejects with DISPATCH.NO_API_QUOTE when no carrier returns a price', async () => {
    const { service } = setup(async () => {
      throw new Error('all down');
    });

    await expect(service.price(request())).rejects.toMatchObject({
      code: 'DISPATCH.NO_API_QUOTE',
    });
    await expect(service.price(request())).rejects.toBeInstanceOf(
      ApplicationError,
    );
  });

  it('rejects with retryable DISPATCH.QUOTE_UNAVAILABLE when no price arrives because a carrier is temporarily down', async () => {
    const { service } = setup(async (accountId) => {
      if (accountId === ids.ghnAccount)
        throw new ApplicationError({
          category: 'DEPENDENCY_TIMEOUT',
          code: 'CARRIER.REQUEST_TIMEOUT',
          message: 'test-only timeout',
          retryable: true,
        });
      throw new Error('RATE_QUOTE.GHTK_QUOTE_REJECTED');
    });

    await expect(service.price(request())).rejects.toMatchObject({
      code: 'DISPATCH.QUOTE_UNAVAILABLE',
      category: 'DEPENDENCY_UNAVAILABLE',
      retryable: true,
    });
  });

  it('prices a return from the customer ward without the warehouse pickup point or seller rules', async () => {
    const { service, scenarios, rules, engine } = setup(async () => ({
      quotedPriceVnd: 25000,
      deliveryDays: 3,
    }));

    const result = await service.price(
      request({
        direction: 'RETURN',
        originWardCode: 'W-CUSTOMER',
        destinationWardCode: 'W-WAREHOUSE',
      }),
    );

    expect(scenarios).toHaveLength(2);
    for (const { scenario } of scenarios)
      expect(scenario).toMatchObject({
        originDivisionCode: 'W-CUSTOMER',
        destinationDivisionCode: 'W-WAREHOUSE',
        useAccountPickup: false,
      });
    expect(rules.effective).not.toHaveBeenCalled();
    expect(engine.evaluate).not.toHaveBeenCalled();
    expect(result.evidence).toMatchObject({
      priceSource: 'CARRIER_API_PREBOOK',
      direction: 'RETURN',
    });
  });

  it('includes all active priced carriers when ignoreRuleFilter is true while keeping matched rule first', async () => {
    const { service, engine } = setup(async (accountId) =>
      accountId === ids.ghnAccount
        ? { quotedPriceVnd: 32000, deliveryDays: 2 }
        : { quotedPriceVnd: 20000, deliveryDays: null },
    );
    (engine.evaluate as jest.Mock).mockReturnValue({
      ruleId: '00000000-0000-4000-8000-000000000099',
      ruleVersion: 1,
      action: { carrierServiceId: ids.ghnService, fallbackServiceIds: [] },
    });

    const strict = await service.price(request({ tier: 'EXPRESS' }));
    expect(strict.candidates.map((c) => c.carrierCode)).toEqual(['GHN']);

    const allActive = await service.price(
      request({ tier: 'EXPRESS', ignoreRuleFilter: true }),
    );
    expect(allActive.candidates.map((c) => c.carrierCode)).toEqual([
      'GHN',
      'GHTK',
    ]);
  });
});
