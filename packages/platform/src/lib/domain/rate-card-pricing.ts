import type { ProposalObservation } from './rate-proposal';

export interface PricingService {
  id: string;
  name: string;
  carrierId: string;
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

export interface RoutePricingResult {
  rows: ProposalObservation[];
  servicesWithoutPrice: string[];
}

/** API-only optimiser input. Missing prices are excluded; missing ETA never comes from a zone. */
export function priceRoutes(input: {
  routes: readonly PricingRoute[];
  apiQuotes: readonly ApiRouteQuote[];
  services: readonly PricingService[];
  warehouseProvince: ReadonlyMap<string, string>;
  provinceByWard: ReadonlyMap<string, string>;
}): RoutePricingResult {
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
  const withoutPrice = new Set<string>();
  for (const { route, ids } of routes.values()) {
    for (const service of input.services) {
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
      if (
        !api ||
        (api.deliverable &&
          (api.priceVnd === null ||
            !Number.isSafeInteger(api.priceVnd) ||
            api.priceVnd <= 0))
      ) {
        withoutPrice.add(service.name);
        continue;
      }
      rows.push({
        ...row,
        priceVnd: api.priceVnd,
        deliveryDays: api.deliveryDays,
      });
    }
  }
  return {
    rows,
    servicesWithoutPrice: [...withoutPrice].sort(),
  };
}
