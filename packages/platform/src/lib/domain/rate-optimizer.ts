export type RateOptimizationObjective =
  | 'CHEAPEST'
  | 'FASTEST'
  | 'BALANCED'
  | 'CAPACITY';
type RuleCondition =
  | { readonly kind: 'ALL'; readonly conditions: readonly RuleCondition[] }
  | {
      readonly kind: 'PREDICATE';
      readonly field: 'deliveryTier';
      readonly operator: 'EQ';
      readonly value: 'ECONOMY' | 'BALANCED' | 'EXPRESS';
    }
  | {
      readonly kind: 'PREDICATE';
      readonly field: 'provinceCode';
      readonly operator: 'IN';
      readonly values: readonly string[];
    }
  | {
      readonly kind: 'PREDICATE';
      readonly field: 'weightG';
      readonly operator: 'GT' | 'LTE';
      readonly value: number;
    }
  | {
      readonly kind: 'PREDICATE';
      readonly field: 'isCod';
      readonly operator: 'EQ';
      readonly value: boolean;
    };

export interface RateOptimizationCandidate {
  serviceId: string;
  serviceName: string;
  deliverable: boolean;
  eligible: boolean;
  priceVnd: number | null;
  deliveryDays: number | null;
  capacityUtilizationPct: number | null;
}

export interface RateOptimizationScenario {
  id: string;
  warehouseId: string | null;
  destinationProvinceCode: string;
  /** The band covers weights above this value, up to and including weightMaxG. */
  weightMinExclusiveG: number;
  weightMaxG: number;
  isCod: boolean;
  candidates: readonly RateOptimizationCandidate[];
}

export interface RateOptimizationInput {
  objective: RateOptimizationObjective;
  weights?: { cost: number; time: number; capacity: number };
  /** CHEAPEST only: services slower than this are not eligible. */
  maxDeliveryDays?: number | null;
  /** CHEAPEST only: prices within this percentage of the cheapest count as a tie and are ordered by ETA. */
  priceTieTolerancePct?: number;
  scenarios: readonly RateOptimizationScenario[];
}

export interface RateScenarioDecision {
  scenarioId: string;
  selectedServiceId: string | null;
  rankedServiceIds: readonly string[];
  rationale: {
    objective: RateOptimizationObjective;
    eligibleCount: number;
    selectedPriceVnd: number | null;
    selectedDeliveryDays: number | null;
    selectedCapacityUtilizationPct: number | null;
    reason: string;
  };
}

export interface ProposedCarrierRule {
  name: string;
  kind: 'CARRIER';
  warehouseId: string | null;
  exceptionTenantId: null;
  priority: number;
  condition: RuleCondition;
  action: { carrierServiceId: string; fallbackServiceIds: readonly string[] };
  scenarioIds: readonly string[];
  coverage: {
    provinceCodes: readonly string[];
    weightMinExclusiveG: number;
    weightMaxG: number;
    /** True only for a COD-only rule; false when the rule also covers COD orders or is prepaid-only. */
    isCod: boolean;
  };
}

/** Whether a rule applies to COD orders only, prepaid orders only, or both. */
type CodScope = 'COD' | 'PREPAID' | 'ANY';

const MAX_PROVINCES_PER_RULE = 50;
export const DEFAULT_PRICE_TIE_TOLERANCE_PCT = 2;
const DEFAULT_WEIGHTS = { cost: 0.7, time: 0.3, capacity: 0 } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function finitePositive(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value >= 0;
}

function normalize(values: readonly number[], value: number): number {
  const min = Math.min(...values);
  const max = Math.max(...values);
  return max === min ? 0 : (value - min) / (max - min);
}

function validate(input: RateOptimizationInput): void {
  if (
    !['CHEAPEST', 'FASTEST', 'BALANCED', 'CAPACITY'].includes(input.objective)
  )
    throw new Error('RATE_OPTIMIZER.INVALID_OBJECTIVE');
  if (!input.scenarios.length || input.scenarios.length > 500)
    throw new Error('RATE_OPTIMIZER.INVALID_SCENARIOS');
  if (
    new Set(input.scenarios.map((scenario) => scenario.id)).size !==
    input.scenarios.length
  )
    throw new Error('RATE_OPTIMIZER.DUPLICATE_SCENARIO');
  for (const scenario of input.scenarios) {
    if (
      !scenario.id ||
      !scenario.destinationProvinceCode ||
      !Number.isSafeInteger(scenario.weightMinExclusiveG) ||
      !Number.isSafeInteger(scenario.weightMaxG) ||
      scenario.weightMinExclusiveG < 0 ||
      scenario.weightMaxG <= scenario.weightMinExclusiveG ||
      !scenario.candidates.length ||
      scenario.candidates.some((candidate) => !UUID.test(candidate.serviceId))
    )
      throw new Error('RATE_OPTIMIZER.INVALID_SCENARIO');
  }
  if (input.objective === 'BALANCED') {
    const weights = input.weights ?? DEFAULT_WEIGHTS;
    const values = [weights.cost, weights.time, weights.capacity];
    if (
      values.some(
        (value) => !Number.isFinite(value) || value < 0 || value > 1,
      ) ||
      Math.abs(values.reduce((sum, value) => sum + value, 0) - 1) > 0.000001
    )
      throw new Error('RATE_OPTIMIZER.INVALID_WEIGHTS');
  }
}

function rank(
  objective: RateOptimizationObjective,
  candidates: readonly RateOptimizationCandidate[],
  weights: NonNullable<RateOptimizationInput['weights']>,
  maxDeliveryDays: number | null,
  tieTolerancePct: number,
): RateOptimizationCandidate[] {
  const eligible = candidates.filter(
    (candidate) => candidate.eligible && candidate.deliverable,
  );
  if (objective === 'CHEAPEST') {
    // Price first; services within the tie tolerance of the cheapest are re-ordered by ETA.
    const priced = eligible
      .filter((candidate) => finitePositive(candidate.priceVnd))
      .filter(
        (candidate) =>
          maxDeliveryDays === null ||
          (candidate.deliveryDays !== null &&
            candidate.deliveryDays <= maxDeliveryDays),
      )
      .sort(
        (a, b) =>
          a.priceVnd! - b.priceVnd! ||
          (a.deliveryDays ?? Infinity) - (b.deliveryDays ?? Infinity),
      );
    if (!priced.length) return priced;
    const ceiling = priced[0]!.priceVnd! * (1 + tieTolerancePct / 100);
    const tied = priced
      .filter((candidate) => candidate.priceVnd! <= ceiling)
      .sort(
        (a, b) =>
          (a.deliveryDays ?? Infinity) - (b.deliveryDays ?? Infinity) ||
          a.priceVnd! - b.priceVnd!,
      );
    return [
      ...tied,
      ...priced.filter((candidate) => candidate.priceVnd! > ceiling),
    ];
  }
  if (objective === 'FASTEST') {
    return eligible
      .filter((candidate) => finitePositive(candidate.deliveryDays))
      .sort(
        (a, b) =>
          a.deliveryDays! - b.deliveryDays! ||
          (a.priceVnd ?? Infinity) - (b.priceVnd ?? Infinity),
      );
  }
  if (objective === 'CAPACITY') {
    return eligible
      .filter((candidate) => finitePositive(candidate.capacityUtilizationPct))
      .sort(
        (a, b) =>
          a.capacityUtilizationPct! - b.capacityUtilizationPct! ||
          (a.priceVnd ?? Infinity) - (b.priceVnd ?? Infinity),
      );
  }
  const comparable = eligible.filter(
    (candidate) =>
      (weights.cost === 0 || finitePositive(candidate.priceVnd)) &&
      (weights.time === 0 || finitePositive(candidate.deliveryDays)) &&
      (weights.capacity === 0 ||
        finitePositive(candidate.capacityUtilizationPct)),
  );
  const prices = comparable.flatMap((candidate) =>
    finitePositive(candidate.priceVnd) ? [candidate.priceVnd] : [],
  );
  const times = comparable.flatMap((candidate) =>
    finitePositive(candidate.deliveryDays) ? [candidate.deliveryDays] : [],
  );
  const capacities = comparable.flatMap((candidate) =>
    finitePositive(candidate.capacityUtilizationPct)
      ? [candidate.capacityUtilizationPct]
      : [],
  );
  return comparable.sort((a, b) => {
    const score = (candidate: RateOptimizationCandidate) => {
      let total = 0;
      if (weights.cost > 0)
        total += weights.cost * normalize(prices, candidate.priceVnd!);
      if (weights.time > 0)
        total += weights.time * normalize(times, candidate.deliveryDays!);
      if (weights.capacity > 0)
        total +=
          weights.capacity *
          normalize(capacities, candidate.capacityUtilizationPct!);
      return total;
    };
    return score(a) - score(b) || a.priceVnd! - b.priceVnd!;
  });
}

function conditionFor(
  provinceCodes: readonly string[],
  sample: RateOptimizationScenario,
  objective: RateOptimizationObjective,
  codScope: CodScope,
): RuleCondition {
  return {
    kind: 'ALL',
    conditions: [
      {
        kind: 'PREDICATE',
        field: 'deliveryTier',
        operator: 'EQ',
        value:
          objective === 'FASTEST'
            ? 'EXPRESS'
            : objective === 'BALANCED'
              ? 'BALANCED'
              : 'ECONOMY',
      },
      {
        kind: 'PREDICATE',
        field: 'provinceCode',
        operator: 'IN',
        values: provinceCodes,
      },
      ...(sample.weightMinExclusiveG > 0
        ? [
            {
              kind: 'PREDICATE',
              field: 'weightG',
              operator: 'GT',
              value: sample.weightMinExclusiveG,
            } as const,
          ]
        : []),
      {
        kind: 'PREDICATE',
        field: 'weightG',
        operator: 'LTE',
        value: sample.weightMaxG,
      },
      ...(codScope === 'ANY'
        ? []
        : [
            {
              kind: 'PREDICATE',
              field: 'isCod',
              operator: 'EQ',
              value: codScope === 'COD',
            } as const,
          ]),
    ],
  };
}

function slotKey(scenario: RateOptimizationScenario): string {
  return [
    scenario.warehouseId,
    scenario.weightMinExclusiveG,
    scenario.weightMaxG,
    scenario.destinationProvinceCode,
  ].join('|');
}

/**
 * A route is split by COD only when both COD and prepaid samples were quoted for it and they
 * rank services differently (COD fees differ by carrier). Otherwise one rule serves both, so a
 * prepaid-only sample set does not exclude COD orders from every rule.
 */
function codSplitSlots(
  ranked: ReadonlyMap<string, string>,
  scenarios: readonly RateOptimizationScenario[],
): Set<string> {
  const rankings = new Map<
    string,
    { cod: Set<string>; prepaid: Set<string> }
  >();
  for (const scenario of scenarios) {
    const ranking = ranked.get(scenario.id);
    if (ranking === undefined) continue;
    const key = slotKey(scenario);
    const slot = rankings.get(key) ?? { cod: new Set(), prepaid: new Set() };
    (scenario.isCod ? slot.cod : slot.prepaid).add(ranking);
    rankings.set(key, slot);
  }
  const split = new Set<string>();
  for (const [key, slot] of rankings)
    if (
      slot.cod.size > 0 &&
      slot.prepaid.size > 0 &&
      (slot.cod.size !== slot.prepaid.size ||
        [...slot.cod].some((ranking) => !slot.prepaid.has(ranking)))
    )
      split.add(key);
  return split;
}

export function optimizeRateScenarios(input: RateOptimizationInput): {
  objective: RateOptimizationObjective;
  decisions: readonly RateScenarioDecision[];
  rules: readonly ProposedCarrierRule[];
  uncoveredScenarioIds: readonly string[];
} {
  validate(input);
  const weights = input.weights ?? DEFAULT_WEIGHTS;
  const decisions: RateScenarioDecision[] = [];
  const groups = new Map<
    string,
    {
      serviceId: string;
      fallbacks: string[];
      codScope: CodScope;
      scenarios: RateOptimizationScenario[];
    }
  >();
  const uncoveredScenarioIds: string[] = [];
  const rankedByScenario = new Map(
    input.scenarios.map((scenario) => [
      scenario.id,
      rank(
        input.objective,
        scenario.candidates,
        weights,
        input.maxDeliveryDays ?? null,
        input.priceTieTolerancePct ?? DEFAULT_PRICE_TIE_TOLERANCE_PCT,
      ),
    ]),
  );
  const splitSlots = codSplitSlots(
    new Map(
      [...rankedByScenario]
        .filter(([, ranked]) => ranked.length > 0)
        .map(([id, ranked]) => [
          id,
          ranked
            .slice(0, 11)
            .map((candidate) => candidate.serviceId)
            .join(','),
        ]),
    ),
    input.scenarios,
  );

  for (const scenario of input.scenarios) {
    const ranked = rankedByScenario.get(scenario.id) ?? [];
    const winner = ranked[0];
    if (!winner) {
      uncoveredScenarioIds.push(scenario.id);
      decisions.push({
        scenarioId: scenario.id,
        selectedServiceId: null,
        rankedServiceIds: [],
        rationale: {
          objective: input.objective,
          eligibleCount: 0,
          selectedPriceVnd: null,
          selectedDeliveryDays: null,
          selectedCapacityUtilizationPct: null,
          reason:
            'No eligible carrier has the data required by this objective.',
        },
      });
      continue;
    }
    const fallbacks = ranked
      .slice(1, 11)
      .map((candidate) => candidate.serviceId);
    const codScope: CodScope = splitSlots.has(slotKey(scenario))
      ? scenario.isCod
        ? 'COD'
        : 'PREPAID'
      : 'ANY';
    const groupKey = [
      scenario.warehouseId,
      scenario.weightMinExclusiveG,
      scenario.weightMaxG,
      codScope,
      winner.serviceId,
      fallbacks.join(','),
    ].join('|');
    const group = groups.get(groupKey) ?? {
      serviceId: winner.serviceId,
      fallbacks,
      codScope,
      scenarios: [],
    };
    group.scenarios.push(scenario);
    groups.set(groupKey, group);
    decisions.push({
      scenarioId: scenario.id,
      selectedServiceId: winner.serviceId,
      rankedServiceIds: ranked.map((candidate) => candidate.serviceId),
      rationale: {
        objective: input.objective,
        eligibleCount: ranked.length,
        selectedPriceVnd: winner.priceVnd,
        selectedDeliveryDays: winner.deliveryDays,
        selectedCapacityUtilizationPct: winner.capacityUtilizationPct,
        reason: `Selected by ${input.objective.toLowerCase()} objective among eligible services.`,
      },
    });
  }

  const rules: ProposedCarrierRule[] = [];
  let priority = 0;
  for (const group of groups.values()) {
    for (
      let offset = 0;
      offset < group.scenarios.length;
      offset += MAX_PROVINCES_PER_RULE
    ) {
      const batch = group.scenarios.slice(
        offset,
        offset + MAX_PROVINCES_PER_RULE,
      );
      const sample = batch[0]!;
      const provinceCodes = [
        ...new Set(batch.map((scenario) => scenario.destinationProvinceCode)),
      ].sort();
      rules.push({
        name: `Rate proposal ${input.objective.toLowerCase()} ${priority + 1}`,
        kind: 'CARRIER',
        warehouseId: sample.warehouseId,
        exceptionTenantId: null,
        priority,
        condition: conditionFor(
          provinceCodes,
          sample,
          input.objective,
          group.codScope,
        ),
        action: {
          carrierServiceId: group.serviceId,
          fallbackServiceIds: group.fallbacks,
        },
        scenarioIds: batch.map((scenario) => scenario.id),
        coverage: {
          provinceCodes,
          weightMinExclusiveG: sample.weightMinExclusiveG,
          weightMaxG: sample.weightMaxG,
          isCod: group.codScope === 'COD',
        },
      });
      priority += 1;
    }
  }
  return {
    objective: input.objective,
    decisions,
    rules,
    uncoveredScenarioIds,
  };
}
