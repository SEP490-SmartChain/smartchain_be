import 'reflect-metadata';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaPlatformRlsContext } from '@orca/db';

import { RateProposalService } from './rate-proposal.service';

const context: OrcaPlatformRlsContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000000-0000-4000-8000-000000000001',
  action: 'carrier_purchase.read',
};

function fixture() {
  const startedAt = new Date('2026-11-18T00:00:00Z');
  const services = [
    '00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000003',
  ].map((id) => ({
    id,
    name: id.toUpperCase(),
    carrierId: id,
    carrier: { name: id.toUpperCase() },
  }));
  const tx = {
    carrierRateCard: {
      findMany: jest.fn(() => {
        throw new Error('Manual cards must not be read');
      }),
    },
    rateCollectionJob: {
      findMany: jest.fn(async () =>
        services.map(({ id }) => ({
          id: `job-${id}`,
          carrierId: id,
          carrierAccountId: `account-${id}`,
          startedAt,
          isSample: true,
        })),
      ),
    },
    rateQuoteObservation: {
      findMany: jest.fn(async () =>
        services.map(({ id }, index) => ({
          collectionJobId: `job-${id}`,
          scenarioId: id,
          serviceId: id,
          quotedPriceVnd: new Prisma.Decimal(index === 0 ? 32000 : 27000),
          deliveryDays: new Prisma.Decimal(2),
          isDeliverable: true,
        })),
      ),
    },
    rateCollectionScenario: {
      findMany: jest.fn(async () =>
        services.map(({ id }) => ({
          id,
          originWarehouseId: '00000000-0000-4000-8000-000000000004',
          destinationDivisionCode: 'ward',
          weightG: 2000,
          isCod: false,
        })),
      ),
    },
    adminDivision: {
      findMany: jest.fn(async () => [
        { code: 'ward', parentCode: '79', parent: { name: 'Hồ Chí Minh' } },
      ]),
    },
    carrierService: { findMany: jest.fn(async () => services) },
    warehouse: {
      findMany: jest.fn(async () => [
        {
          id: '00000000-0000-4000-8000-000000000004',
          name: 'Kho Hà Nội',
          code: 'HN',
          provinceCode: '01',
        },
      ]),
    },
    carrierZone: { findMany: jest.fn(async () => []) },
    rateChangeAlert: { findMany: jest.fn(async () => []) },
    rateRuleProposal: { create: jest.fn(async () => ({ id: 'proposal' })) },
  };
  const db = {
    withOrcaContext: jest.fn(
      async (
        _context: OrcaPlatformRlsContext,
        work: (transaction: typeof tx) => Promise<unknown>,
      ) => work(tx),
    ),
  };
  const service = new RateProposalService(db as unknown as PrismaService);
  return { tx, service };
}

describe('RateProposalService API-only prices', () => {
  beforeEach(() =>
    jest.spyOn(PrismaService, 'applyOrcaContext').mockResolvedValue(undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('returns collected prices without reading manual cards for the comparison', async () => {
    const { tx, service } = fixture();

    const result = await service.latestQuotes(context);

    expect(result.rows[0]?.quotes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          serviceId: '00000000-0000-4000-8000-000000000002',
          priceVnd: 32000,
          cardPriceVnd: null,
        }),
        expect.objectContaining({
          serviceId: '00000000-0000-4000-8000-000000000003',
          priceVnd: 27000,
          cardPriceVnd: null,
        }),
      ]),
    );
    expect(tx.carrierRateCard.findMany).not.toHaveBeenCalled();
  });

  it('generates carrier rules from API observations with no purchase-card fallback', async () => {
    const { tx, service } = fixture();
    const get = jest
      .spyOn(service, 'get')
      .mockResolvedValue({ id: 'proposal' } as Awaited<
        ReturnType<RateProposalService['get']>
      >);

    await service.generate(context, 'CHEAPEST');

    expect(tx.rateRuleProposal.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          basis: expect.objectContaining({ priceSource: 'CARRIER_API' }),
          proposedRules: expect.arrayContaining([
            expect.objectContaining({
              action: expect.objectContaining({
                carrierServiceId: '00000000-0000-4000-8000-000000000003',
              }),
            }),
          ]),
        }),
      }),
    );
    expect(tx.carrierRateCard.findMany).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledWith(context, 'proposal');
  });
});

it('approves a legacy pending balanced proposal with its independent tier without changing evidence', () => {
  const { service } = fixture();
  const rule = {
    name: 'Legacy',
    kind: 'CARRIER' as const,
    warehouseId: null,
    exceptionTenantId: null,
    priority: 1,
    stopOnMatch: true,
    scenarioIds: [],
    coverage: {
      provinceCodes: ['01'],
      weightMinExclusiveG: 0,
      weightMaxG: 1000,
      isCod: false,
    },
    condition: {
      kind: 'ALL' as const,
      conditions: [
        {
          kind: 'PREDICATE' as const,
          field: 'deliveryTier' as const,
          operator: 'EQ' as const,
          value: 'ECONOMY' as const,
        },
      ],
    },
    action: {
      carrierServiceId: '00000000-0000-4000-8000-000000000002',
      fallbackServiceIds: [],
    },
  };
  const [result] = service.ruleDefinitions('proposal', [rule], 'BALANCED');
  expect(result?.definition.condition).toMatchObject({
    conditions: [{ value: 'BALANCED' }],
  });
  expect(rule.condition.conditions[0]?.value).toBe('ECONOMY');
});
