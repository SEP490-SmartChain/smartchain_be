import { optimizeRateScenarios } from './rate-optimizer';

const cheap = '00000000-0000-4000-8000-000000000001';
const fast = '00000000-0000-4000-8000-000000000002';
const available = '00000000-0000-4000-8000-000000000003';

function scenario(overrides: Record<string, unknown> = {}) {
  return {
    id: 'scenario-1',
    destinationProvinceCode: '79',
    warehouseId: null,
    weightMinExclusiveG: 500,
    weightMaxG: 1000,
    isCod: false,
    candidates: [
      {
        serviceId: cheap,
        serviceName: 'Low cost',
        deliverable: true,
        eligible: true,
        priceVnd: 18000,
        deliveryDays: 3,
        capacityUtilizationPct: 80,
      },
      {
        serviceId: fast,
        serviceName: 'Fast',
        deliverable: true,
        eligible: true,
        priceVnd: 25000,
        deliveryDays: 1,
        capacityUtilizationPct: 40,
      },
      {
        serviceId: available,
        serviceName: 'Unavailable',
        deliverable: false,
        eligible: true,
        priceVnd: 1000,
        deliveryDays: 0.5,
        capacityUtilizationPct: 10,
      },
    ],
    ...overrides,
  } as const;
}

describe('optimizeRateScenarios', () => {
  it('chooses the cheapest deliverable service and emits an existing-rule-compatible condition', () => {
    const result = optimizeRateScenarios({
      objective: 'CHEAPEST',
      scenarios: [scenario()],
    });
    expect(result.decisions[0]?.selectedServiceId).toBe(cheap);
    expect(result.uncoveredScenarioIds).toEqual([]);
    expect(result.rules[0]).toMatchObject({
      kind: 'CARRIER',
      action: { carrierServiceId: cheap, fallbackServiceIds: [fast] },
      condition: {
        kind: 'ALL',
        conditions: expect.arrayContaining([
          {
            kind: 'PREDICATE',
            field: 'deliveryTier',
            operator: 'EQ',
            value: 'ECONOMY',
          },
          {
            kind: 'PREDICATE',
            field: 'provinceCode',
            operator: 'IN',
            values: ['79'],
          },
          { kind: 'PREDICATE', field: 'weightG', operator: 'GT', value: 500 },
          { kind: 'PREDICATE', field: 'weightG', operator: 'LTE', value: 1000 },
        ]),
      },
    });
  });

  it('orders services within the price tie tolerance by ETA and enforces the ETA ceiling', () => {
    const near = '00000000-0000-4000-8000-000000000004';
    const base = scenario();
    const candidates = [
      ...base.candidates,
      {
        serviceId: near,
        serviceName: 'Near tie',
        deliverable: true,
        eligible: true,
        priceVnd: 18300,
        deliveryDays: 2,
        capacityUtilizationPct: 50,
      },
    ];
    const tied = optimizeRateScenarios({
      objective: 'CHEAPEST',
      scenarios: [{ ...base, candidates }],
    });
    expect(tied.decisions[0]?.rankedServiceIds).toEqual([near, cheap, fast]);
    const capped = optimizeRateScenarios({
      objective: 'CHEAPEST',
      maxDeliveryDays: 2,
      scenarios: [{ ...base, candidates }],
    });
    expect(capped.decisions[0]?.rankedServiceIds).toEqual([near, fast]);
  });

  it('scopes fastest proposals to express orders', () => {
    const result = optimizeRateScenarios({
      objective: 'FASTEST',
      scenarios: [scenario()],
    });
    expect(result.rules[0]?.condition).toMatchObject({
      kind: 'ALL',
      conditions: expect.arrayContaining([
        {
          kind: 'PREDICATE',
          field: 'deliveryTier',
          operator: 'EQ',
          value: 'EXPRESS',
        },
      ]),
    });
  });

  it('merges provinces with the same winner in one weight band into one rule', () => {
    const result = optimizeRateScenarios({
      objective: 'CHEAPEST',
      scenarios: [
        scenario(),
        scenario({ id: 'scenario-2', destinationProvinceCode: '01' }),
      ],
    });
    expect(result.rules).toHaveLength(1);
    expect(result.rules[0]?.coverage.provinceCodes).toEqual(['01', '79']);
  });

  it('supports fastest, capacity and weighted balanced objectives', () => {
    expect(
      optimizeRateScenarios({ objective: 'FASTEST', scenarios: [scenario()] })
        .decisions[0]?.selectedServiceId,
    ).toBe(fast);
    expect(
      optimizeRateScenarios({ objective: 'CAPACITY', scenarios: [scenario()] })
        .decisions[0]?.selectedServiceId,
    ).toBe(fast);
    expect(
      optimizeRateScenarios({
        objective: 'BALANCED',
        weights: { cost: 0, time: 1, capacity: 0 },
        scenarios: [scenario()],
      }).decisions[0]?.selectedServiceId,
    ).toBe(fast);
  });

  it('does not manufacture a decision when the objective data is missing', () => {
    const result = optimizeRateScenarios({
      objective: 'FASTEST',
      scenarios: [
        scenario({
          candidates: [
            {
              serviceId: cheap,
              serviceName: 'No ETA',
              deliverable: true,
              eligible: true,
              priceVnd: 18000,
              deliveryDays: null,
              capacityUtilizationPct: null,
            },
          ],
        }),
      ],
    });
    expect(result.decisions[0]?.selectedServiceId).toBeNull();
    expect(result.uncoveredScenarioIds).toEqual(['scenario-1']);
    expect(result.rules).toEqual([]);
  });

  it('rejects weights that do not form a normalized objective', () => {
    expect(() =>
      optimizeRateScenarios({
        objective: 'BALANCED',
        weights: { cost: 0.6, time: 0.6, capacity: 0 },
        scenarios: [scenario()],
      }),
    ).toThrow('RATE_OPTIMIZER.INVALID_WEIGHTS');
  });
});

it.each([
  ['CHEAPEST', 'ECONOMY'],
  ['BALANCED', 'BALANCED'],
  ['FASTEST', 'EXPRESS'],
] as const)('scopes %s proposals to %s orders', (objective, deliveryTier) => {
  const result = optimizeRateScenarios({ objective, scenarios: [scenario()] });
  expect(result.rules[0]?.condition).toMatchObject({
    kind: 'ALL',
    conditions: expect.arrayContaining([
      {
        kind: 'PREDICATE',
        field: 'deliveryTier',
        operator: 'EQ',
        value: deliveryTier,
      },
    ]),
  });
});

describe('optimizeRateScenarios COD condition', () => {
  const codPredicates = (rule: { condition: unknown } | undefined) =>
    JSON.stringify(rule?.condition).match(/"field":"isCod"[^}]*/g) ?? [];

  it('returns a rule without a COD condition when only prepaid samples were quoted', () => {
    const result = optimizeRateScenarios({
      objective: 'CHEAPEST',
      scenarios: [scenario()],
    });

    expect(result.rules).toHaveLength(1);
    expect(codPredicates(result.rules[0])).toEqual([]);
    expect(result.rules[0]?.coverage.isCod).toBe(false);
  });

  it('returns one rule without a COD condition when COD and prepaid samples pick the same services', () => {
    const result = optimizeRateScenarios({
      objective: 'CHEAPEST',
      scenarios: [
        scenario({ id: 'prepaid' }),
        scenario({ id: 'cod', isCod: true }),
      ],
    });

    expect(result.rules).toHaveLength(1);
    expect(result.rules[0]?.scenarioIds).toEqual(['prepaid', 'cod']);
    expect(codPredicates(result.rules[0])).toEqual([]);
  });

  it('returns separate COD and prepaid rules when the COD fee changes the winner', () => {
    const prepaid = scenario({ id: 'prepaid' });
    const cod = scenario({
      id: 'cod',
      isCod: true,
      candidates: prepaid.candidates.map((candidate) =>
        candidate.serviceId === cheap
          ? { ...candidate, priceVnd: 30000 }
          : candidate,
      ),
    });

    const result = optimizeRateScenarios({
      objective: 'CHEAPEST',
      scenarios: [prepaid, cod],
    });

    expect(result.rules).toHaveLength(2);
    const prepaidRule = result.rules.find((rule) =>
      rule.scenarioIds.includes('prepaid'),
    );
    const codRule = result.rules.find((rule) =>
      rule.scenarioIds.includes('cod'),
    );
    expect(prepaidRule?.action.carrierServiceId).toBe(cheap);
    expect(codRule?.action.carrierServiceId).toBe(fast);
    expect(codPredicates(prepaidRule)).toEqual([
      '"field":"isCod","operator":"EQ","value":false',
    ]);
    expect(codPredicates(codRule)).toEqual([
      '"field":"isCod","operator":"EQ","value":true',
    ]);
    expect(codRule?.coverage.isCod).toBe(true);
  });
});
