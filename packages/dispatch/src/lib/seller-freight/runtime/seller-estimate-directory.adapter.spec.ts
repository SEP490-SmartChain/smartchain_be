import { ConfigService } from '@nestjs/config';
import type { DispatchCarrierDirectory } from '@orca/catalog';
import {
  SellerCarrierMaterialPort,
  type SellerCarrierQuoteMaterial,
} from '@orca/catalog';
import { DispatchRuleReader, RuleEngine } from '@orca/rules';

import { CarrierPricingService } from '../../services/carrier-pricing.service';
import { SellerQuoteService } from '../pricing/seller-quote.service';
import { EstimateLimitPort } from '../shared/ports';
import {
  makeActorScope,
  makeOrigin,
  makeQuoteInput,
} from '../shared/test-fixtures';
import { SellerEstimateDirectoryAdapter } from './seller-estimate-directory.adapter';

function buildMaterial(): SellerCarrierQuoteMaterial {
  return {
    origin: makeOrigin(),
    originGeo: {
      code: '79001',
      type: 'WARD',
      name: 'Phường Linh Xuân',
      parent: {
        code: '79',
        type: 'PROVINCE',
        name: 'Thành phố Hồ Chí Minh',
        parent: null,
        locationMappings: [],
      },
      locationMappings: [],
    },
    destinationGeo: {
      code: '01001',
      type: 'WARD',
      name: 'Phường Phúc Xá',
      parent: {
        code: '01',
        type: 'PROVINCE',
        name: 'Thành phố Hà Nội',
        parent: null,
        locationMappings: [],
      },
      locationMappings: [],
    },
    accounts: [
      {
        id: '00001020-0000-4000-8000-000000000001',
        carrierId: '00001200-0000-4000-8000-000000000001',
        carrierCode: 'GHN',
        environment: 'SANDBOX',
        keyVersion: 'v1',
        encryptedCredentials: {},
        pickupMapping: {},
      },
      {
        id: '00001020-0000-4000-8000-000000000002',
        carrierId: '00001200-0000-4000-8000-000000000002',
        carrierCode: 'GHTK',
        environment: 'SANDBOX',
        keyVersion: 'v1',
        encryptedCredentials: {},
        pickupMapping: {},
      },
    ],
    services: [
      {
        id: '00001210-0000-4000-8000-000000000001',
        code: '2',
        carrierId: '00001200-0000-4000-8000-000000000001',
        maxWeightG: 30000,
        maxLengthCm: 150,
        maxWidthCm: 150,
        maxHeightCm: 150,
        maxDimensionSumCm: 300,
      },
      {
        id: '00001210-0000-4000-8000-000000000002',
        code: 'ROAD',
        carrierId: '00001200-0000-4000-8000-000000000002',
        maxWeightG: 20000,
        maxLengthCm: 120,
        maxWidthCm: 120,
        maxHeightCm: 120,
        maxDimensionSumCm: 250,
      },
    ],
    zones: [
      {
        carrierId: '00001200-0000-4000-8000-000000000002',
        etaDays: 3,
      },
    ],
    rules: [
      {
        id: '00001300-0000-4000-8000-000000000001',
        publishedVersion: 1,
        snapshot: {
          definition: {
            name: 'Balanced GHN primary',
            kind: 'CARRIER',
            priority: 1,
            warehouseId: null,
            exceptionTenantId: null,
            condition: {
              kind: 'PREDICATE',
              field: 'deliveryTier',
              operator: 'EQ',
              value: 'BALANCED',
            },
            action: {
              carrierServiceId: '00001210-0000-4000-8000-000000000001',
              fallbackServiceIds: ['00001210-0000-4000-8000-000000000002'],
            },
          },
        },
      },
    ],
    endpoints: [
      {
        carrierCode: 'GHN',
        environment: 'SANDBOX',
        baseUrl: 'http://ghn.test.invalid',
        apiVersion: 'v2',
      },
      {
        carrierCode: 'GHTK',
        environment: 'SANDBOX',
        baseUrl: 'http://ghtk.test.invalid',
        apiVersion: 'v1',
      },
    ],
  };
}

describe('SellerEstimateDirectoryAdapter (A2/C11 rule & pricing parity)', () => {
  it('loads SQL material once per estimate request, evaluates tier rules, and matches CarrierPricingService top choice', async () => {
    const material = buildMaterial();
    const previewQuote = jest.fn(async (scenario) =>
      scenario.carrierAccount.carrierCode === 'GHN'
        ? { kind: 'PRICED' as const, amountVnd: '39000', deliveryDays: 1 }
        : { kind: 'PRICED' as const, amountVnd: '32000', deliveryDays: 3 },
    );
    const loadQuoteMaterial = jest.fn().mockResolvedValue(material);
    const materialPort: SellerCarrierMaterialPort = {
      listOrigins: jest.fn().mockResolvedValue([material.origin]),
      requireOrigin: jest.fn().mockResolvedValue(material.origin),
      loadQuoteMaterial,
      previewQuote,
    };

    const config = new ConfigService();
    const engine = new RuleEngine();
    const directoryAdapter = new SellerEstimateDirectoryAdapter(
      materialPort,
      engine,
      config,
    );
    const limiter: EstimateLimitPort = { consume: jest.fn() };
    const sellerQuote = new SellerQuoteService(
      directoryAdapter,
      directoryAdapter,
      directoryAdapter,
      limiter,
    );

    const input = makeQuoteInput();
    const sellerResult = await sellerQuote.estimate(makeActorScope(), input);

    // 1 SQL material load shared across all 3 tiers + 2 carrier calls deduplicated!
    expect(loadQuoteMaterial).toHaveBeenCalledTimes(1);
    expect(previewQuote).toHaveBeenCalledTimes(2);
    expect(sellerResult.tiers[1]).toEqual({
      tier: 'BALANCED',
      status: 'QUOTED',
      amountVnd: '39000',
      deliveryDays: 1,
    });
    expect(sellerResult.tiers[0]).toEqual({
      tier: 'ECONOMY',
      status: 'QUOTED',
      amountVnd: '32000',
      deliveryDays: 3,
    });

    // Cross-check parity with production CarrierPricingService on the exact same rule/services/quotes.
    const carrierPricing = new CarrierPricingService(
      config,
      {
        accounts: async () =>
          material.accounts.map((a) => ({
            ...a,
            orcaCarrier: { code: a.carrierCode },
          })),
        services: async () => material.services,
      } as unknown as DispatchCarrierDirectory,
      {
        quote: async (_ctx: unknown, accountId: string) =>
          accountId.endsWith('0001')
            ? {
                quotedPriceVnd: 39000,
                deliveryDays: 1,
                isDeliverable: true,
                feeBreakdown: {},
              }
            : {
                quotedPriceVnd: 32000,
                deliveryDays: 3,
                isDeliverable: true,
                feeBreakdown: {},
              },
      } as never,
      {
        effective: async () => [
          {
            id: material.rules[0]!.id,
            version: 1,
            kind: 'CARRIER',
            priority: 1,
            isEnabled: true,
            exceptionTenantId: null,
            condition: (
              material.rules[0]!.snapshot as {
                definition: { condition: unknown };
              }
            ).definition.condition as never,
            action: (
              material.rules[0]!.snapshot as { definition: { action: unknown } }
            ).definition.action as never,
          },
        ],
      } as unknown as DispatchRuleReader,
      engine,
    );

    const balancedWorkerPricing = await carrierPricing.price({
      context: {
        actorScope: 'SYSTEM',
        systemJob: 'dispatch_booking',
        jobId: '00001280-0000-4000-8000-000000000001',
        tenantId: makeActorScope().tenantId,
        action: 'shipment.read',
      },
      tenantId: makeActorScope().tenantId,
      warehouseId: input.originWarehouseId,
      environment: 'SANDBOX',
      direction: 'OUTBOUND',
      tier: 'BALANCED',
      originWardCode: '79001',
      destinationWardCode: '01001',
      destinationProvinceCode: '01',
      weightG: 500,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      itemCount: 1,
      declaredValueVnd: '200000',
      codVnd: '200000',
    });

    expect(balancedWorkerPricing.candidates[0]?.serviceId).toBe(
      material.services[0]?.id,
    );
    expect(balancedWorkerPricing.candidates[0]?.purchaseVnd).toBe(
      sellerResult.tiers[1].status === 'QUOTED'
        ? sellerResult.tiers[1].amountVnd
        : '',
    );

    const allForReview = await directoryAdapter.eligible(
      makeActorScope(),
      input,
      {
        includeAllEligible: true,
      },
    );
    const balancedReview = allForReview.find((t) => t.tier === 'BALANCED');
    expect(balancedReview?.preferredServiceIds).toEqual([
      material.services[0]?.id,
      material.services[1]?.id,
    ]);
    expect(balancedReview?.candidates.map((c) => c.serviceId)).toEqual([
      material.services[0]?.id,
      material.services[1]?.id,
    ]);

    const singleServiceRuleMaterial = {
      ...material,
      rules: [
        {
          ...material.rules[0]!,
          snapshot: {
            definition: {
              ...(
                material.rules[0]!.snapshot as {
                  definition: Record<string, unknown>;
                }
              ).definition,
              action: {
                carrierServiceId: material.services[0]!.id,
                fallbackServiceIds: [],
              },
            },
          },
        },
      ],
    };
    const singleRuleAdapter = new SellerEstimateDirectoryAdapter(
      {
        listOrigins: jest.fn(),
        requireOrigin: jest.fn(),
        loadQuoteMaterial: jest
          .fn()
          .mockResolvedValue(singleServiceRuleMaterial),
        previewQuote: jest.fn(),
      },
      engine,
      config,
    );
    const strictOnly = (
      await singleRuleAdapter.eligible(makeActorScope(), makeQuoteInput())
    ).find((t) => t.tier === 'BALANCED');
    expect(strictOnly?.candidates.map((c) => c.serviceId)).toEqual([
      material.services[0]?.id,
    ]);
    const expandedForSeller = (
      await singleRuleAdapter.eligible(makeActorScope(), makeQuoteInput(), {
        includeAllEligible: true,
      })
    ).find((t) => t.tier === 'BALANCED');
    expect(expandedForSeller?.preferredServiceIds).toEqual([
      material.services[0]?.id,
    ]);
    expect(expandedForSeller?.candidates.map((c) => c.serviceId)).toEqual([
      material.services[0]?.id,
      material.services[1]?.id,
    ]);
  });
});
