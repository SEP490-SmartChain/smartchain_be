export interface PutawayBinCandidate {
  readonly binId: string;
  readonly code: string;
  readonly freeUnits: number;
  /** Matching SKU/lot, matching SKU, same seller, then empty. */
  readonly preference: 0 | 1 | 2 | 3;
}
export interface PutawayPlanPart {
  readonly binId: string;
  readonly qty: number;
}

/** Capacity is computed from exact persisted physical snapshots before calling this planner. */
export function planPutaway(
  qty: number,
  candidates: readonly PutawayBinCandidate[],
): readonly PutawayPlanPart[] | null {
  if (!Number.isSafeInteger(qty) || qty <= 0 || qty > 2147483647)
    throw new RangeError('Putaway quantity must be a positive bounded integer');
  const ids = new Set<string>();
  for (const bin of candidates) {
    if (
      !bin.binId ||
      ids.has(bin.binId) ||
      !Number.isSafeInteger(bin.freeUnits) ||
      bin.freeUnits < 0 ||
      ![0, 1, 2, 3].includes(bin.preference)
    )
      throw new RangeError(
        'Putaway candidates must be unique and capacity-bounded',
      );
    ids.add(bin.binId);
  }
  const eligible = [...candidates]
    .filter((b) => b.freeUnits > 0)
    .sort(
      (a, b) =>
        a.preference - b.preference ||
        a.code.localeCompare(b.code) ||
        a.binId.localeCompare(b.binId),
    );
  // A single compatible bin avoids unnecessary split tasks, even if a better match is too small.
  const whole = eligible.find((b) => b.freeUnits >= qty);
  if (whole) return [{ binId: whole.binId, qty }];
  const parts: PutawayPlanPart[] = [];
  let remaining = qty;
  for (const bin of eligible) {
    const count = Math.min(remaining, bin.freeUnits);
    parts.push({ binId: bin.binId, qty: count });
    remaining -= count;
    if (remaining === 0) return parts;
  }
  return null;
}
