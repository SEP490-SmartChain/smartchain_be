export type DeliveryTier = 'ECONOMY' | 'BALANCED' | 'EXPRESS';

export interface RankableQuote {
  readonly carrierId: string;
  readonly priceVnd: number;
  /** Carrier delivery estimate in days; `null` when the carrier gave none. */
  readonly deliveryDays: number | null;
}

function hasValidPrice(quote: RankableQuote): boolean {
  // A 0 VND quote is a sandbox/parse artefact, never a real carrier price.
  return Number.isSafeInteger(quote.priceVnd) && quote.priceVnd > 0;
}

/**
 * Orders quotes exactly as an approved carrier rule lists its services (main, then fallbacks), so a
 * carrier that does not quote or refuses the booking is replaced by the next one in that order.
 * The rule already encodes the tier decision, so prices and estimates do not reorder it; a service
 * the rule does not list is never booked.
 */
export function orderQuotesByRule<T extends RankableQuote>(
  quotes: readonly T[],
  ruleServiceIds: readonly string[],
  serviceIdOf: (quote: T) => string,
): T[] {
  const seen = new Set<string>();
  return ruleServiceIds.flatMap((serviceId) => {
    const quote = quotes.find(
      (item) => serviceIdOf(item) === serviceId && hasValidPrice(item),
    );
    if (!quote || seen.has(quote.carrierId)) return [];
    seen.add(quote.carrierId);
    return [quote];
  });
}

/**
 * Orders valid carrier quotes for a delivery tier and keeps the best quote per carrier, so a carrier
 * that fails or refuses at booking is replaced by the next carrier. ECONOMY prefers the lowest fee,
 * EXPRESS the shortest estimate (a quote without an estimate cannot serve EXPRESS).
 */
export function rankCarrierQuotes<T extends RankableQuote>(
  quotes: readonly T[],
  tier: DeliveryTier,
): T[] {
  const eligible = quotes.filter(
    (quote) =>
      hasValidPrice(quote) &&
      (tier === 'ECONOMY' ||
        (quote.deliveryDays !== null &&
          Number.isFinite(quote.deliveryDays) &&
          quote.deliveryDays >= 0)),
  );
  const days = (quote: T) => quote.deliveryDays ?? Number.POSITIVE_INFINITY;
  const prices = eligible.map((quote) => quote.priceVnd);
  const times = eligible.map(days);
  const normalized = (values: readonly number[], value: number) => {
    const min = Math.min(...values),
      max = Math.max(...values);
    return max === min ? 0 : (value - min) / (max - min);
  };
  // Same 70% price / 30% time model as the approved BALANCED proposal objective.
  const balancedScore = (quote: T) =>
    0.7 * normalized(prices, quote.priceVnd) +
    0.3 * normalized(times, days(quote));
  const sorted = [...eligible].sort((a, b) =>
    tier === 'BALANCED'
      ? balancedScore(a) - balancedScore(b) ||
        a.priceVnd - b.priceVnd ||
        days(a) - days(b)
      : tier === 'EXPRESS'
        ? days(a) - days(b) || a.priceVnd - b.priceVnd
        : a.priceVnd - b.priceVnd || days(a) - days(b),
  );
  const seen = new Set<string>();
  return sorted.filter((quote) => {
    if (seen.has(quote.carrierId)) return false;
    seen.add(quote.carrierId);
    return true;
  });
}
