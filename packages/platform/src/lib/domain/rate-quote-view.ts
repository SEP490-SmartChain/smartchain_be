import { bandLowerLimit } from './rate-proposal';

export interface QuoteScenarioInfo {
  id: string;
  originWarehouseId: string | null;
  destinationDivisionCode: string;
  weightG: number;
  isCod: boolean;
}

export interface LatestQuote {
  expectedDeliveryAt?: string | null;
  scenarioId: string;
  serviceId: string;
  priceVnd: number | null;
  deliveryDays: number | null;
  deliverable: boolean;
  /** Price of the effective purchase card for this route and weight; null when there is none. */
  cardPriceVnd?: number | null;
  /** The carrier's price zone for this route, e.g. NOI_TINH or DAC_BIET. */
  zone?: string | null;
}

export interface QuoteCellView {
  expectedDeliveryAt: string | null;
  serviceId: string;
  priceVnd: number | null;
  previousPriceVnd: number | null;
  deltaPct: number | null;
  deliveryDays: number | null;
  isDeliverable: boolean;
  cardPriceVnd: number | null;
  /** How far the carrier's quote is above (+) or below (−) the purchase card, in percent. */
  cardDeltaPct: number | null;
  zone: string | null;
}

export interface QuoteRowView {
  key: string;
  originWarehouseId: string | null;
  provinceName: string;
  weightG: number;
  isCod: boolean;
  quotes: QuoteCellView[];
}

/** Lays the newest quote of every carrier side by side per origin warehouse, destination province and weight band limit. */
export function buildQuoteRows(
  latest: readonly LatestQuote[],
  previousPriceByScenario: ReadonlyMap<string, number>,
  scenarios: readonly QuoteScenarioInfo[],
  provinceNameByWard: ReadonlyMap<string, string>,
): QuoteRowView[] {
  const scenarioById = new Map(
    scenarios.map((scenario) => [scenario.id, scenario]),
  );
  const rows = new Map<string, QuoteRowView>();
  for (const quote of latest) {
    const scenario = scenarioById.get(quote.scenarioId);
    const provinceName =
      scenario && provinceNameByWard.get(scenario.destinationDivisionCode);
    if (!scenario || !provinceName || bandLowerLimit(scenario.weightG) === null)
      continue;
    const key = [
      scenario.originWarehouseId ?? '',
      provinceName,
      scenario.weightG,
      scenario.isCod ? 'COD' : 'PREPAID',
    ].join('|');
    const row = rows.get(key) ?? {
      key,
      originWarehouseId: scenario.originWarehouseId,
      provinceName,
      weightG: scenario.weightG,
      isCod: scenario.isCod,
      quotes: [],
    };
    const previous = previousPriceByScenario.get(quote.scenarioId) ?? null;
    const deltaPct =
      quote.priceVnd !== null && previous !== null && previous > 0
        ? Math.round(((quote.priceVnd - previous) / previous) * 10_000) / 100
        : null;
    const card = quote.cardPriceVnd ?? null;
    row.quotes = row.quotes.filter(
      (cell) => cell.serviceId !== quote.serviceId,
    );
    row.quotes.push({
      expectedDeliveryAt:
        quote.expectedDeliveryAt &&
        Number.isFinite(Date.parse(quote.expectedDeliveryAt))
          ? quote.expectedDeliveryAt
          : null,
      serviceId: quote.serviceId,
      priceVnd: quote.priceVnd,
      previousPriceVnd: previous,
      deltaPct,
      deliveryDays: quote.deliveryDays,
      isDeliverable: quote.deliverable,
      cardPriceVnd: card,
      cardDeltaPct:
        quote.priceVnd !== null && card !== null && card > 0
          ? Math.round(((quote.priceVnd - card) / card) * 10_000) / 100
          : null,
      zone: quote.zone ?? null,
    });
    rows.set(key, row);
  }
  return [...rows.values()].sort(
    (a, b) =>
      (a.originWarehouseId ?? '').localeCompare(b.originWarehouseId ?? '') ||
      a.provinceName.localeCompare(b.provinceName) ||
      a.weightG - b.weightG ||
      a.key.localeCompare(b.key),
  );
}
