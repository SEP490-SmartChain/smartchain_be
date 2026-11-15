import type { PurchaseCostCard } from '@orca/shared';

import type { ProposalObservation } from './rate-proposal';

/** One published, currently effective band row of carrier_rate_cards. */
export interface PurchaseCardRow {
  groupId: string;
  version: number;
  serviceId: string;
  zone: string;
  volumeTierMin: number;
  volumeTierMax: number | null;
  policy: unknown;
  minWeightG: number;
  maxWeightG: number | null;
  includedWeightG: number;
  stepWeightG: number;
  basePriceVnd: string;
  stepPriceVnd: string;
}

export interface PricingService {
  id: string;
  name: string;
  carrierId: string;
  monthlyPurchaseVolumeCount: number;
}

export interface PricingZone {
  carrierId: string;
  fromProvince: string;
  toProvince: string;
  zone: string;
  etaDays: number;
}

/** A sample route as the carriers' APIs were asked about it. */
export interface PricingRoute {
  scenarioId: string;
  originWarehouseId: string | null;
  destinationDivisionCode: string;
  weightG: number;
  isCod: boolean;
}

/** What a carrier API said about a route for ORCA's own account: the price ORCA pays. */
export interface ApiRouteQuote {
  scenarioId: string;
  serviceId: string;
  deliverable: boolean;
  priceVnd: number | null;
  deliveryDays: number | null;
}

export interface UsedPurchaseCard {
  serviceId: string;
  zone: string;
  groupId: string;
  version: number;
}

export interface RoutePricingResult {
  rows: ProposalObservation[];
  /** Services without an API price that were priced from their purchase card. */
  servicesFromCard: string[];
  /** Services that serve a route's zone but have neither an API price nor a single effective card. */
  servicesWithoutPrice: string[];
  /** Services whose delivery time came from the zone setting because their API gave none. */
  servicesWithZoneEta: string[];
  cardsUsed: UsedPurchaseCard[];
}

/**
 * The purchase card that rating would use: same service and zone, volume tier containing the
 * carrier's monthly volume. Two matching cards are ambiguous, so neither is used.
 */
export function selectPurchaseCard(
  rows: readonly PurchaseCardRow[],
  service: PricingService,
  zone: string,
): { groupId: string; version: number; card: PurchaseCostCard } | null {
  const matching = rows.filter(
    (row) =>
      row.serviceId === service.id &&
      row.zone === zone &&
      service.monthlyPurchaseVolumeCount >= row.volumeTierMin &&
      (row.volumeTierMax === null ||
        service.monthlyPurchaseVolumeCount < row.volumeTierMax),
  );
  const groups = [...new Set(matching.map((row) => row.groupId))];
  if (groups.length !== 1) return null;
  const bands = matching
    .filter((row) => row.groupId === groups[0])
    .sort((a, b) => a.minWeightG - b.minWeightG);
  const first = bands[0]!;
  return {
    groupId: first.groupId,
    version: first.version,
    card: {
      policy: first.policy,
      bands: bands.map((row) => ({
        minWeightG: row.minWeightG,
        maxWeightG: row.maxWeightG,
        includedWeightG: row.includedWeightG,
        stepWeightG: row.stepWeightG,
        basePriceVnd: row.basePriceVnd,
        stepPriceVnd: row.stepPriceVnd,
      })),
    },
  };
}

/**
 * Builds the optimiser input. A carrier API quote for ORCA's own account is the price ORCA pays, so
 * it is the cost whenever the API returned one. A service the API did not price (no account, or an
 * error) falls back to its effective purchase card for the route's zone, with the zone delivery time
 * when the API gave none. An API answer of "not deliverable" is kept so the optimiser excludes it.
 */
export function priceRoutes(input: {
  routes: readonly PricingRoute[];
  apiQuotes: readonly ApiRouteQuote[];
  services: readonly PricingService[];
  zones: readonly PricingZone[];
  cards: readonly PurchaseCardRow[];
  warehouseProvince: ReadonlyMap<string, string>;
  provinceByWard: ReadonlyMap<string, string>;
  priceAt: (card: PurchaseCostCard, weightG: number) => number | null;
}): RoutePricingResult {
  const zoneOf = new Map(
    input.zones.map((row) => [
      `${row.carrierId}|${row.fromProvince}|${row.toProvince}`,
      row,
    ]),
  );
  const apiByScenario = new Map<string, ApiRouteQuote>();
  for (const quote of input.apiQuotes)
    apiByScenario.set(`${quote.scenarioId}|${quote.serviceId}`, quote);

  // Carriers are asked about the same route under their own scenario IDs; merge them per route.
  const routes = new Map<
    string,
    { route: PricingRoute; origin: string; destination: string; ids: string[] }
  >();
  for (const route of input.routes) {
    const origin = route.originWarehouseId
      ? input.warehouseProvince.get(route.originWarehouseId)
      : undefined;
    const destination = input.provinceByWard.get(route.destinationDivisionCode);
    if (!origin || !destination) continue;
    const key = [
      route.originWarehouseId,
      destination,
      route.weightG,
      route.isCod,
    ].join('|');
    const entry = routes.get(key) ?? { route, origin, destination, ids: [] };
    entry.ids.push(route.scenarioId);
    routes.set(key, entry);
  }

  const rows: ProposalObservation[] = [];
  const fromCard = new Set<string>();
  const withoutPrice = new Set<string>();
  const zoneEta = new Set<string>();
  const used = new Map<string, UsedPurchaseCard>();
  for (const { route, origin, destination, ids } of routes.values()) {
    for (const service of input.services) {
      const zone = zoneOf.get(`${service.carrierId}|${origin}|${destination}`);
      const api = ids
        .map((id) => apiByScenario.get(`${id}|${service.id}`))
        .find((quote) => quote !== undefined);
      const row = {
        scenarioId: route.scenarioId,
        originWarehouseId: route.originWarehouseId,
        destinationDivisionCode: route.destinationDivisionCode,
        weightG: route.weightG,
        isCod: route.isCod,
        serviceId: service.id,
        serviceName: service.name,
        deliverable: api?.deliverable ?? true,
      };
      const apiDays = api?.deliveryDays ?? null;
      if (api && (api.priceVnd !== null || !api.deliverable)) {
        if (apiDays === null && zone) zoneEta.add(service.name);
        rows.push({
          ...row,
          priceVnd: api.priceVnd,
          deliveryDays: apiDays ?? zone?.etaDays ?? null,
        });
        continue;
      }
      if (!zone) continue;
      const selected = selectPurchaseCard(input.cards, service, zone.zone);
      const price = selected
        ? input.priceAt(selected.card, route.weightG)
        : null;
      if (price === null) {
        withoutPrice.add(service.name);
        continue;
      }
      fromCard.add(service.name);
      used.set(`${service.id}|${zone.zone}`, {
        serviceId: service.id,
        zone: zone.zone,
        groupId: selected!.groupId,
        version: selected!.version,
      });
      if (apiDays === null) zoneEta.add(service.name);
      rows.push({
        ...row,
        priceVnd: price,
        deliveryDays: apiDays ?? zone.etaDays,
      });
    }
  }
  return {
    rows,
    servicesFromCard: [...fromCard].sort(),
    servicesWithoutPrice: [...withoutPrice].sort(),
    servicesWithZoneEta: [...zoneEta].sort(),
    cardsUsed: [...used.values()],
  };
}
