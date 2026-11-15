import { createHash } from 'node:crypto';

export type RateScenarioSource = 'AUTO' | 'MANUAL';

export interface SampleWarehouse {
  warehouseId: string;
  provinceCode: string;
  wardCode: string | null;
  regionCode: string;
}

export interface SampleOrderGroup {
  warehouseId: string;
  destinationProvinceCode: string;
  destinationWardCode: string;
  originZone: string;
  destinationZone: string;
  weightG: number;
  codValueVnd: number;
  orderCount: number;
}

export interface SampleDefaultRoute {
  originProvinceCode: string;
  destinationProvinceCode: string;
  originZone: string;
  destinationZone: string;
  receiverArea: 'WARD' | 'COMMUNE';
}

export interface SamplePlannerConfig {
  fallbackWeightPointsG: readonly number[];
  defaultRoutes: readonly SampleDefaultRoute[];
  thresholdOffsetsG: readonly number[];
  maxHistoryGroups: number;
  maxSamplesPerWarehouse: number;
  maxSamplesPerCarrier: number;
  maxTotalSamples: number;
}

export interface CarrierWeightThreshold {
  serviceId: string;
  weightG: number;
}

export interface PlannedSample {
  source: RateScenarioSource;
  sampleGroupId: string;
  sampleOrderCount: number;
  warehouseId: string;
  carrierId: string;
  originDivisionCode: string;
  destinationDivisionCode: string;
  originZone: string;
  destZone: string;
  receiverArea: 'WARD' | 'COMMUNE';
  weightG: number;
  codValueVnd: number;
  serviceId: string;
  name: string;
}

const MAX_WEIGHT_G = 2_000_000;

function validWeight(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_WEIGHT_G;
}

function normalizedRouteKey(
  sample: Pick<
    PlannedSample,
    | 'warehouseId'
    | 'originDivisionCode'
    | 'destinationDivisionCode'
    | 'weightG'
    | 'codValueVnd'
  >,
): string {
  return [
    sample.warehouseId,
    sample.originDivisionCode,
    sample.destinationDivisionCode,
    sample.weightG,
    sample.codValueVnd > 0 ? 'COD' : 'PREPAID',
  ].join('|');
}

function stableId(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function scenarioName(sampleGroupId: string): string {
  return `AUTO ${sampleGroupId.slice(0, 20)}`;
}

function orderPriority(
  left: SampleOrderGroup,
  right: SampleOrderGroup,
): number {
  return (
    right.orderCount - left.orderCount ||
    left.warehouseId.localeCompare(right.warehouseId) ||
    left.destinationProvinceCode.localeCompare(right.destinationProvinceCode) ||
    left.destinationWardCode.localeCompare(right.destinationWardCode) ||
    left.weightG - right.weightG
  );
}

/**
 * Representative sample routes per carrier zone. Carriers price by zone, so asking a few
 * destinations of each zone reconstructs the tariff: up to `perZone` provinces spread over the
 * zone (lowest and highest province code), plus one commune (xã) destination per zone because
 * carriers charge communes more than urban wards. Routes are shared by all carriers.
 */
export function representativeRoutes(input: {
  zones: readonly {
    carrierId: string;
    fromProvince: string;
    toProvince: string;
    zone: string;
  }[];
  originRegion: ReadonlyMap<string, string>;
  perZone?: number;
}): SampleDefaultRoute[] {
  const perZone = Math.max(1, input.perZone ?? 2);
  const groups = new Map<
    string,
    { from: string; zone: string; to: string[] }
  >();
  for (const row of input.zones) {
    if (!input.originRegion.has(row.fromProvince)) continue;
    const key = `${row.carrierId}|${row.fromProvince}|${row.zone}`;
    const group = groups.get(key) ?? {
      from: row.fromProvince,
      zone: row.zone,
      to: [],
    };
    group.to.push(row.toProvince);
    groups.set(key, group);
  }
  const routes = new Map<string, SampleDefaultRoute>();
  const add = (
    from: string,
    to: string,
    zone: string,
    receiverArea: 'WARD' | 'COMMUNE',
  ) => {
    const key = `${from}|${to}|${receiverArea}`;
    if (!routes.has(key))
      routes.set(key, {
        originProvinceCode: from,
        destinationProvinceCode: to,
        originZone: input.originRegion.get(from)!,
        destinationZone: zone,
        receiverArea,
      });
  };
  for (const origin of [...input.originRegion.keys()].sort())
    add(origin, origin, input.originRegion.get(origin)!, 'WARD');
  for (const group of [...groups.values()].sort(
    (a, b) => a.from.localeCompare(b.from) || a.zone.localeCompare(b.zone),
  )) {
    const sorted = [...new Set(group.to)].sort();
    const picked = [
      ...new Set(
        perZone === 1
          ? [sorted[0]!]
          : [...sorted.slice(0, perZone - 1), sorted[sorted.length - 1]!],
      ),
    ];
    for (const to of picked) add(group.from, to, group.zone, 'WARD');
    add(group.from, picked[0]!, group.zone, 'COMMUNE');
  }
  return [...routes.values()];
}

/** Generates a bounded, repeatable quote grid from aggregate history, configurable cold-start routes and tariff boundaries. */
export function planRateSamples(input: {
  warehouses: readonly SampleWarehouse[];
  destinationPoints?: readonly {
    provinceCode: string;
    divisionCode: string;
    receiverArea: 'WARD' | 'COMMUNE';
  }[];
  orderGroups: readonly SampleOrderGroup[];
  services: readonly {
    id: string;
    carrierId: string;
    maxWeightG: number | null;
  }[];
  thresholds: readonly CarrierWeightThreshold[];
  config: SamplePlannerConfig;
}): PlannedSample[] {
  const {
    warehouses,
    destinationPoints = [],
    orderGroups,
    services,
    thresholds,
    config,
  } = input;
  if (!warehouses.length || !services.length) return [];
  if (
    config.maxHistoryGroups < 1 ||
    config.maxSamplesPerWarehouse < 1 ||
    config.maxSamplesPerCarrier < 1 ||
    config.maxTotalSamples < 1
  )
    throw new Error('SAMPLE_PLANNER.INVALID_LIMIT');
  if (
    config.fallbackWeightPointsG.some((weight) => !validWeight(weight)) ||
    config.thresholdOffsetsG.some(
      (offset) => !Number.isSafeInteger(offset) || offset < 1,
    )
  )
    throw new Error('SAMPLE_PLANNER.INVALID_WEIGHT_CONFIG');

  const warehouseById = new Map(
    warehouses.map((warehouse) => [warehouse.warehouseId, warehouse]),
  );
  const history = [...orderGroups]
    .filter(
      (group) =>
        warehouseById.has(group.warehouseId) &&
        group.destinationWardCode &&
        validWeight(group.weightG) &&
        group.orderCount > 0,
    )
    .sort(orderPriority)
    .slice(0, config.maxHistoryGroups);
  type Base = Omit<
    PlannedSample,
    'name' | 'sampleGroupId' | 'sampleOrderCount' | 'serviceId' | 'carrierId'
  >;
  const bases = new Map<string, Base & { sampleOrderCount: number }>();

  const addBase = (values: Base & { sampleOrderCount: number }) => {
    if (!validWeight(values.weightG)) return;
    const key = normalizedRouteKey(values);
    const prior = bases.get(key);
    if (!prior || values.sampleOrderCount > prior.sampleOrderCount)
      bases.set(key, values);
  };

  for (const warehouse of warehouses) {
    if (!warehouse.wardCode) continue;
    const warehouseHistory = history.filter(
      (group) => group.warehouseId === warehouse.warehouseId,
    );
    for (const group of warehouseHistory) {
      addBase({
        source: 'AUTO',
        sampleOrderCount: group.orderCount,
        warehouseId: warehouse.warehouseId,
        originDivisionCode: warehouse.wardCode,
        destinationDivisionCode: group.destinationWardCode,
        originZone: group.originZone,
        destZone: group.destinationZone,
        receiverArea: 'WARD',
        weightG: group.weightG,
        codValueVnd: group.codValueVnd,
      });
    }
    // Configured routes keep every carrier zone sampled even where order history is thin;
    // without them, a warehouse with no history still asks for its own province.
    const configuredRoutes = config.defaultRoutes.filter(
      (route) => route.originProvinceCode === warehouse.provinceCode,
    );
    const routes = configuredRoutes.length
      ? configuredRoutes
      : warehouseHistory.length
        ? []
        : [
            {
              originProvinceCode: warehouse.provinceCode,
              destinationProvinceCode: warehouse.provinceCode,
              originZone: warehouse.regionCode,
              destinationZone: warehouse.regionCode,
              receiverArea: 'WARD' as const,
            },
          ];
    for (const route of routes) {
      const point = destinationPoints.find(
        (candidate) =>
          candidate.provinceCode === route.destinationProvinceCode &&
          candidate.receiverArea === route.receiverArea,
      );
      const warehousePoint =
        route.receiverArea === 'WARD'
          ? warehouses.find(
              (candidate) =>
                candidate.provinceCode === route.destinationProvinceCode &&
                candidate.wardCode,
            )
          : undefined;
      const destinationWardCode =
        point?.divisionCode ?? warehousePoint?.wardCode;
      if (!destinationWardCode) continue;
      for (const weightG of config.fallbackWeightPointsG) {
        addBase({
          source: 'AUTO',
          sampleOrderCount: 0,
          warehouseId: warehouse.warehouseId,
          originDivisionCode: warehouse.wardCode,
          destinationDivisionCode: destinationWardCode,
          originZone: route.originZone,
          destZone: route.destinationZone,
          receiverArea: route.receiverArea,
          weightG,
          codValueVnd: 0,
        });
      }
    }
  }

  // Ask just below and above each service's own tariff/service thresholds.
  const planned = new Map<string, PlannedSample>();
  const byWarehouseCarrier = new Map<string, number>();
  const byCarrier = new Map<string, number>();
  for (const base of bases.values()) {
    for (const service of services) {
      const serviceThresholds = thresholds.filter(
        (threshold) => threshold.serviceId === service.id,
      );
      const serviceBoundaryWeights = new Set(
        serviceThresholds.flatMap((threshold) =>
          config.thresholdOffsetsG.flatMap((offset) => [
            threshold.weightG - offset,
            threshold.weightG + offset,
          ]),
        ),
      );
      const candidateWeights = new Set([
        base.weightG,
        ...serviceBoundaryWeights,
      ]);
      const sortedWeights = [...candidateWeights]
        .filter(validWeight)
        .sort((a, b) => a - b);
      for (const weightG of sortedWeights) {
        const sample = { ...base, weightG };
        const key = normalizedRouteKey(sample);
        if (service.maxWeightG !== null && weightG > service.maxWeightG)
          continue;
        const crossCarrierKey = `${key}|${service.carrierId}|${service.id}`;
        if (planned.has(crossCarrierKey)) continue;
        const limitKey = `${base.warehouseId}|${service.carrierId}`;
        const count = byWarehouseCarrier.get(limitKey) ?? 0;
        const carrierCount = byCarrier.get(service.carrierId) ?? 0;
        if (
          count >= config.maxSamplesPerWarehouse ||
          carrierCount >= config.maxSamplesPerCarrier ||
          planned.size >= config.maxTotalSamples
        )
          continue;
        const id = stableId(key);
        planned.set(crossCarrierKey, {
          ...sample,
          carrierId: service.carrierId,
          serviceId: service.id,
          sampleGroupId: id,
          name: scenarioName(id),
        });
        byWarehouseCarrier.set(limitKey, count + 1);
        byCarrier.set(service.carrierId, carrierCount + 1);
      }
    }
  }
  return [...planned.values()].sort(
    (a, b) =>
      a.warehouseId.localeCompare(b.warehouseId) ||
      a.carrierId.localeCompare(b.carrierId) ||
      a.serviceId.localeCompare(b.serviceId) ||
      a.weightG - b.weightG,
  );
}
