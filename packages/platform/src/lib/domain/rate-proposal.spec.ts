import { optimizeRateScenarios } from './rate-optimizer';
import {
  bandLowerLimit,
  buildOptimizationScenarios,
  deterministicRuleId,
  expectedSavingPct,
  isComparable,
  planEtaHandling,
  proposedRuleName,
  type ProposalObservation,
} from './rate-proposal';

const GHTK = '11111111-1111-4111-8111-111111111111';
const GHN = '22222222-2222-4222-8222-222222222222';

const obs = (
  serviceId: string,
  price: number | null,
  overrides: Partial<ProposalObservation> = {},
): ProposalObservation => ({
  scenarioId: `${serviceId}-scenario`,
  originWarehouseId: null,
  destinationDivisionCode: '10507',
  weightG: 1000,
  isCod: false,
  serviceId,
  serviceName: serviceId === GHTK ? 'GHTK' : 'GHN',
  deliverable: price !== null,
  priceVnd: price,
  deliveryDays: null,
  ...overrides,
});

describe('rate proposal helpers', () => {
  const provinces = new Map([['10507', '31']]);

  it('compares carriers per province and weight band', () => {
    const scenarios = buildOptimizationScenarios(
      [obs(GHTK, 36000), obs(GHN, 30000)],
      provinces,
    );
    expect(scenarios).toHaveLength(1);
    expect(scenarios[0]).toMatchObject({
      destinationProvinceCode: '31',
      weightMinExclusiveG: 500,
      weightMaxG: 1000,
    });
    expect(scenarios[0]?.candidates).toHaveLength(2);
  });

  it('ignores probes beside a band limit and unknown provinces', () => {
    expect(
      buildOptimizationScenarios(
        [obs(GHTK, 30000, { weightG: 999 })],
        provinces,
      ),
    ).toEqual([]);
    expect(buildOptimizationScenarios([obs(GHTK, 30000)], new Map())).toEqual(
      [],
    );
    expect(bandLowerLimit(500)).toBe(0);
  });

  it('measures the saving of the cheapest choice against the route average', () => {
    const scenarios = buildOptimizationScenarios(
      [obs(GHTK, 36000), obs(GHN, 30000)],
      provinces,
    );
    const { decisions } = optimizeRateScenarios({
      objective: 'CHEAPEST',
      scenarios,
    });
    expect(decisions[0]?.selectedServiceId).toBe(GHN);
    expect(expectedSavingPct(scenarios, decisions)).toBe(9.09);
  });

  it('only compares collections close to each other in time', () => {
    const newest = new Date('2026-11-04T14:00:00Z');
    expect(isComparable(new Date('2026-11-04T09:00:00Z'), newest)).toBe(true);
    expect(isComparable(new Date('2026-11-04T01:00:00Z'), newest)).toBe(false);
  });

  it('names a rule in plain words', () => {
    expect(proposedRuleName(['Đà Nẵng', 'Huế'], 0, 500, 'GHN')).toBe(
      'Đà Nẵng, Huế · đến 500 g → GHN',
    );
    expect(proposedRuleName(['A', 'B', 'C', 'D', 'E'], 500, 1000, 'GHN')).toBe(
      'A, B, C, D +1 · 500 g – 1 kg → GHN',
    );
  });

  it('derives a stable UUID from a hash', () => {
    expect(deterministicRuleId('abcdef0123456789abcdef0123456789')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

describe('planEtaHandling', () => {
  const ghn = obs(GHN, 30000, { deliveryDays: 2 });
  const ghtk = obs(GHTK, 20000);

  it('rejects a day limit when no carrier returns an estimate', () => {
    expect(planEtaHandling('CHEAPEST', 3, [ghtk])).toEqual({ kind: 'REJECT' });
  });

  it('compares on price alone when no carrier returns an estimate and there is no limit', () => {
    const plan = planEtaHandling('CHEAPEST', null, [ghtk]);
    expect(plan).toMatchObject({
      kind: 'RUN',
      applyMaxDeliveryDays: false,
      costOnly: false,
    });
    expect(plan.kind === 'RUN' && plan.notes[0]).toContain(
      'chỉ so sánh theo giá',
    );
  });

  it('applies the limit and names the carrier left out for lacking an estimate', () => {
    const plan = planEtaHandling('CHEAPEST', 3, [ghn, ghtk]);
    expect(plan).toMatchObject({ kind: 'RUN', applyMaxDeliveryDays: true });
    expect(plan.kind === 'RUN' && plan.notes).toEqual([
      'GHTK không trả thời gian giao dự kiến nên không được chọn khi giới hạn giao tối đa 3 ngày.',
    ]);
  });

  it('explains the price-only comparison of a carrier without an estimate when there is no limit', () => {
    const plan = planEtaHandling('CHEAPEST', null, [ghn, ghtk]);
    expect(plan.kind === 'RUN' && plan.notes[0]).toContain(
      'GHTK không trả thời gian giao dự kiến nên chỉ được so theo giá',
    );
  });

  it.each(['BALANCED', 'FASTEST'] as const)(
    'rejects %s without carrier delivery estimates',
    (objective) => {
      expect(planEtaHandling(objective, null, [ghtk])).toEqual({
        kind: 'REJECT',
      });
    },
  );

  it('keeps the selection rule: a known estimate wins a price tie, a limit excludes an unknown one', () => {
    const scenarios = buildOptimizationScenarios(
      [obs(GHN, 20300, { deliveryDays: 2 }), obs(GHTK, 20000)],
      new Map([['10507', '01']]),
    );
    expect(
      optimizeRateScenarios({ objective: 'CHEAPEST', scenarios }).decisions[0]
        ?.selectedServiceId,
    ).toBe(GHN);
    const far = buildOptimizationScenarios(
      [obs(GHN, 30000, { deliveryDays: 2 }), obs(GHTK, 20000)],
      new Map([['10507', '01']]),
    );
    expect(
      optimizeRateScenarios({ objective: 'CHEAPEST', scenarios: far })
        .decisions[0]?.selectedServiceId,
    ).toBe(GHTK);
    expect(
      optimizeRateScenarios({
        objective: 'CHEAPEST',
        maxDeliveryDays: 3,
        scenarios: far,
      }).decisions[0]?.selectedServiceId,
    ).toBe(GHN);
  });
});
