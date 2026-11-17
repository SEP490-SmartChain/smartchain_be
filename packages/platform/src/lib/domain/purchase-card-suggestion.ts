/** One carrier API price for ORCA's account at a sample weight. */
export interface ApiPricePoint {
  weightG: number;
  priceVnd: number;
}

export interface SuggestedBand {
  minWeightG: number;
  maxWeightG: number | null;
  includedWeightG: number;
  stepWeightG: number;
  basePriceVnd: string;
  stepPriceVnd: string;
}

export const SUGGESTION_STEP_G = 500;
const PRICE_ROUNDING_VND = 100;

function stepPrice(from: ApiPricePoint, to: ApiPricePoint): number {
  const steps = Math.ceil((to.weightG - from.weightG) / SUGGESTION_STEP_G);
  const raw = (to.priceVnd - from.priceVnd) / steps;
  return Math.max(0, Math.ceil(raw / PRICE_ROUNDING_VND) * PRICE_ROUNDING_VND);
}

/**
 * Turns carrier API prices at sample weights into purchase card bands. The highest price per weight
 * is kept so the card never undercounts a route of the zone. Each sample weight starts a band that
 * reproduces its API price exactly, steps per 500 g towards the next sample weight in between, and
 * the last band keeps the previous slope above the largest sample weight.
 */
export function suggestPurchaseBands(
  points: readonly ApiPricePoint[],
): SuggestedBand[] {
  const byWeight = new Map<number, number>();
  for (const point of points)
    if (
      Number.isSafeInteger(point.weightG) &&
      point.weightG > 0 &&
      Number.isFinite(point.priceVnd) &&
      point.priceVnd >= 0
    )
      byWeight.set(
        point.weightG,
        Math.max(byWeight.get(point.weightG) ?? 0, Math.round(point.priceVnd)),
      );
  const sorted = [...byWeight]
    .map(([weightG, priceVnd]) => ({ weightG, priceVnd }))
    .sort((a, b) => a.weightG - b.weightG);
  let lastStep = 0;
  return sorted.map((point, index) => {
    const next = sorted[index + 1];
    if (next) lastStep = stepPrice(point, next);
    return {
      minWeightG: index === 0 ? 0 : point.weightG,
      maxWeightG: next?.weightG ?? null,
      includedWeightG: point.weightG,
      stepWeightG: SUGGESTION_STEP_G,
      basePriceVnd: String(point.priceVnd),
      stepPriceVnd: String(lastStep),
    };
  });
}
