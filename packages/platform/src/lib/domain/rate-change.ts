export const DEFAULT_RATE_CHANGE_THRESHOLD_PCT = 5;

export interface ObservedPrice {
  scenarioId: string;
  carrierId: string;
  serviceId: string;
  priceVnd: number;
}

export interface DetectedPriceChange {
  scenarioId: string;
  carrierId: string;
  serviceId: string;
  oldPriceVnd: number;
  newPriceVnd: number;
  deltaPct: number;
}

/** Compares two collections scenario by scenario and keeps moves of at least `thresholdPct`. */
export function detectPriceChanges(
  previous: readonly ObservedPrice[],
  current: readonly ObservedPrice[],
  thresholdPct = DEFAULT_RATE_CHANGE_THRESHOLD_PCT,
): DetectedPriceChange[] {
  if (!(thresholdPct > 0) || !Number.isFinite(thresholdPct))
    throw new Error('RATE_CHANGE.INVALID_THRESHOLD');
  const before = new Map(previous.map((row) => [row.scenarioId, row]));
  const changes: DetectedPriceChange[] = [];
  for (const row of current) {
    const old = before.get(row.scenarioId);
    if (
      !old ||
      old.carrierId !== row.carrierId ||
      old.serviceId !== row.serviceId
    )
      continue;
    if (
      !(old.priceVnd > 0) ||
      !Number.isFinite(row.priceVnd) ||
      row.priceVnd < 0
    )
      continue;
    const deltaPct =
      Math.round(((row.priceVnd - old.priceVnd) / old.priceVnd) * 10_000) / 100;
    if (Math.abs(deltaPct) < thresholdPct) continue;
    changes.push({
      scenarioId: row.scenarioId,
      carrierId: row.carrierId,
      serviceId: row.serviceId,
      oldPriceVnd: old.priceVnd,
      newPriceVnd: row.priceVnd,
      deltaPct,
    });
  }
  return changes.sort(
    (a, b) =>
      Math.abs(b.deltaPct) - Math.abs(a.deltaPct) ||
      a.scenarioId.localeCompare(b.scenarioId),
  );
}
