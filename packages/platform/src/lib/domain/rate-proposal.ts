import type {
  RateOptimizationCandidate,
  RateOptimizationScenario,
  RateScenarioDecision,
} from './rate-optimizer';

/** Upper limits of the weight bands that are compared; a band is priced at its heaviest parcel. */
export const RATE_WEIGHT_BANDS_G = [500, 1000, 2000, 5000] as const;
/** Carriers are only compared when their quotes were collected within this window of each other. */
export const RATE_COMPARABLE_WINDOW_MS = 6 * 60 * 60 * 1000;

export function bandLowerLimit(weightG: number): number | null {
  const index = RATE_WEIGHT_BANDS_G.indexOf(
    weightG as (typeof RATE_WEIGHT_BANDS_G)[number],
  );
  if (index < 0) return null;
  return index === 0 ? 0 : RATE_WEIGHT_BANDS_G[index - 1]!;
}

export function isComparable(collectedAt: Date, newest: Date): boolean {
  return newest.getTime() - collectedAt.getTime() <= RATE_COMPARABLE_WINDOW_MS;
}

export interface ProposalObservation {
  scenarioId: string;
  originWarehouseId: string | null;
  destinationDivisionCode: string;
  weightG: number;
  isCod: boolean;
  serviceId: string;
  serviceName: string;
  deliverable: boolean;
  priceVnd: number | null;
  deliveryDays: number | null;
}

/** One comparison per warehouse, destination province and weight band, using quotes at the band's upper limit. */
export function buildOptimizationScenarios(
  observations: readonly ProposalObservation[],
  provinceByWard: ReadonlyMap<string, string>,
): RateOptimizationScenario[] {
  const groups = new Map<
    string,
    {
      scenario: Omit<RateOptimizationScenario, 'candidates'>;
      candidates: Map<string, RateOptimizationCandidate>;
    }
  >();
  for (const row of observations) {
    const province = provinceByWard.get(row.destinationDivisionCode);
    const lower = bandLowerLimit(row.weightG);
    if (!province || lower === null) continue;
    const id = [
      row.originWarehouseId ?? 'any',
      province,
      row.weightG,
      row.isCod ? 'COD' : 'PREPAID',
    ].join('|');
    const group = groups.get(id) ?? {
      scenario: {
        id,
        warehouseId: row.originWarehouseId,
        destinationProvinceCode: province,
        weightMinExclusiveG: lower,
        weightMaxG: row.weightG,
        isCod: row.isCod,
      },
      candidates: new Map<string, RateOptimizationCandidate>(),
    };
    group.candidates.set(row.serviceId, {
      serviceId: row.serviceId,
      serviceName: row.serviceName,
      deliverable: row.deliverable,
      eligible: true,
      priceVnd: row.priceVnd,
      deliveryDays: row.deliveryDays,
      capacityUtilizationPct: null,
    });
    groups.set(id, group);
  }
  return [...groups.values()]
    .map((group) => ({
      ...group.scenario,
      candidates: [...group.candidates.values()],
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Saving against a blind pick: the average price of all comparable services on a route versus the
 * chosen one. Only routes with at least two priced services count, so one carrier alone saves nothing.
 */
export function expectedSavingPct(
  scenarios: readonly RateOptimizationScenario[],
  decisions: readonly RateScenarioDecision[],
): number | null {
  const byId = new Map(scenarios.map((scenario) => [scenario.id, scenario]));
  let baseline = 0;
  let chosen = 0;
  for (const decision of decisions) {
    const scenario = byId.get(decision.scenarioId);
    if (!scenario || decision.selectedServiceId === null) continue;
    const priced = scenario.candidates.filter(
      (candidate) =>
        candidate.eligible &&
        candidate.deliverable &&
        candidate.priceVnd !== null,
    );
    const winner = priced.find(
      (candidate) => candidate.serviceId === decision.selectedServiceId,
    );
    if (priced.length < 2 || !winner) continue;
    baseline +=
      priced.reduce((sum, candidate) => sum + candidate.priceVnd!, 0) /
      priced.length;
    chosen += winner.priceVnd!;
  }
  return baseline > 0
    ? Math.round(((baseline - chosen) / baseline) * 10_000) / 100
    : null;
}

export type EtaPlan =
  | { kind: 'REJECT' }
  | {
      kind: 'RUN';
      applyMaxDeliveryDays: boolean;
      costOnly: boolean;
      notes: string[];
    };

/**
 * How a run treats services whose carrier publishes no delivery estimate (GHTK's fee API has none).
 * Such a service is never assumed to meet a day limit: it is left out when a limit is set, ranked by
 * price otherwise, and loses price ties to a service with a known estimate. A day limit that no
 * service can be checked against is rejected instead of being silently dropped.
 */
export function planEtaHandling(
  objective: 'CHEAPEST' | 'FASTEST' | 'BALANCED',
  maxDeliveryDays: number | null,
  observations: readonly Pick<
    ProposalObservation,
    'serviceId' | 'serviceName' | 'deliveryDays'
  >[],
): EtaPlan {
  const withEta = new Set(
    observations
      .filter((row) => row.deliveryDays !== null)
      .map((row) => row.serviceId),
  );
  const missing = [
    ...new Set(
      observations
        .filter((row) => !withEta.has(row.serviceId))
        .map((row) => row.serviceName),
    ),
  ].sort();
  const names = missing.join(', ');
  const hasEta = withEta.size > 0;
  const limit = objective === 'CHEAPEST' ? maxDeliveryDays : null;
  if (limit !== null && !hasEta) return { kind: 'REJECT' };

  const notes: string[] = [];
  if (!hasEta) {
    if (objective === 'BALANCED')
      notes.push(
        'Không hãng nào trả thời gian giao dự kiến, nên mục tiêu cân bằng chỉ xét chi phí.',
      );
    else if (objective === 'FASTEST')
      notes.push(
        'Không hãng nào trả thời gian giao dự kiến nên không có tuyến nào xếp hạng được.',
      );
    else
      notes.push(
        'Không hãng nào trả thời gian giao dự kiến nên đề xuất chỉ so sánh theo giá.',
      );
  } else if (missing.length) {
    if (limit !== null)
      notes.push(
        `${names} không trả thời gian giao dự kiến nên không được chọn khi giới hạn giao tối đa ${limit} ngày.`,
      );
    else if (objective === 'CHEAPEST')
      notes.push(
        `${names} không trả thời gian giao dự kiến nên chỉ được so theo giá; khi giá chênh trong 2%, hãng có thời gian giao được ưu tiên.`,
      );
    else
      notes.push(
        `${names} không trả thời gian giao dự kiến nên không được xếp hạng theo thời gian giao.`,
      );
  }
  return {
    kind: 'RUN',
    applyMaxDeliveryDays: limit !== null,
    costOnly: objective === 'BALANCED' && !hasEta,
    notes,
  };
}

/** Deterministic UUID so a retried approval maps each proposed rule to the same rule ID. */
export function deterministicRuleId(hex: string): string {
  const h = hex.toLowerCase().padEnd(32, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function weightText(grams: number): string {
  return grams >= 1000 ? `${grams / 1000} kg` : `${grams} g`;
}

/** The sentence an operator reads in the rule list, e.g. "Đà Nẵng, Huế · đến 1 kg → GHN giao chuẩn". */
export function proposedRuleName(
  provinceNames: readonly string[],
  weightMinExclusiveG: number,
  weightMaxG: number,
  serviceName: string,
): string {
  const band =
    weightMinExclusiveG > 0
      ? `${weightText(weightMinExclusiveG)} – ${weightText(weightMaxG)}`
      : `đến ${weightText(weightMaxG)}`;
  const shown = provinceNames.slice(0, 4).join(', ');
  const more = provinceNames.length > 4 ? ` +${provinceNames.length - 4}` : '';
  return `${shown}${more} · ${band} → ${serviceName}`.slice(0, 150);
}
