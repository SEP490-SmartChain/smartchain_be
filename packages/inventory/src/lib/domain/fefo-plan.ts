import { inventoryError } from './inventory-operation.errors';

export interface FefoCandidate {
  readonly id: string;
  readonly lotId: string;
  readonly binId: string;
  readonly availableQty: number;
  readonly expiresOn: string | null;
  readonly firstReceivedAt: Date;
}

export interface AllocationCandidate extends FefoCandidate {
  readonly trackExpiry: boolean;
  readonly lotStatus: string;
  readonly stockState: string;
  readonly activePosition: boolean;
  readonly storageZone: boolean;
  readonly minOutboundDays: number;
  readonly localDate: string;
}

/** Calendar-day eligibility, independent of host timezone. localDate is warehouse-owned. */
export function isAllocatable(row: AllocationCandidate): boolean {
  return (
    row.activePosition &&
    row.storageZone &&
    row.stockState === 'SELLABLE' &&
    ['SELLABLE', 'NEAR_EXPIRY'].includes(row.lotStatus) &&
    row.availableQty > 0 &&
    (!row.trackExpiry ||
      (row.expiresOn !== null &&
        Date.parse(row.expiresOn) > Date.parse(row.localDate) &&
        Date.parse(row.expiresOn) >=
          Date.parse(row.localDate) + row.minOutboundDays * 86_400_000))
  );
}

/** BR-05 permits an entered expiry with configured shelf life, without manufacture date. */
export function meetsInboundShelfLife(input: {
  expiresOn: Date | null;
  manufacturedOn: Date | null;
  shelfLifeDays: number | null;
  localDate: string;
  minimumPct: number;
}): boolean {
  if (!input.expiresOn)
    throw inventoryError(
      'MISSING_EXPIRY',
      'Expiry-controlled receipt needs an expiry date.',
    );
  if (
    input.manufacturedOn &&
    (input.manufacturedOn.getTime() > Date.parse(input.localDate) ||
      input.expiresOn <= input.manufacturedOn)
  )
    throw inventoryError(
      'MISSING_EXPIRY',
      'Manufacturing and expiry dates must be consistent with receiving.',
    );
  const total =
    input.shelfLifeDays !== null
      ? input.shelfLifeDays * 86_400_000
      : input.manufacturedOn
        ? input.expiresOn.getTime() - input.manufacturedOn.getTime()
        : 0;
  if (total <= 0)
    throw inventoryError(
      'MISSING_EXPIRY',
      'Shelf-life duration is required to evaluate an entered expiry.',
    );
  return (
    (input.expiresOn.getTime() - Date.parse(input.localDate)) * 100 >=
    total * input.minimumPct
  );
}

/** Inputs are eligible, locked positions. Equal expiry uses receipt time then UUID bytes. */
export function planFefo(
  candidates: readonly FefoCandidate[],
  qty: number,
  trackExpiry: boolean,
): readonly (FefoCandidate & { qty: number })[] {
  if (!Number.isSafeInteger(qty) || qty <= 0)
    throw inventoryError(
      'INVALID_QUANTITY',
      'Quantity must be a positive integer.',
    );
  const ordered = [...candidates].sort((a, b) => {
    const expiry = trackExpiry
      ? (a.expiresOn ?? '9999-12-31').localeCompare(b.expiresOn ?? '9999-12-31')
      : 0;
    return (
      expiry ||
      a.firstReceivedAt.getTime() - b.firstReceivedAt.getTime() ||
      (a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
  });
  let remaining = qty;
  const result: (FefoCandidate & { qty: number })[] = [];
  for (const row of ordered) {
    const take = Math.min(remaining, row.availableQty);
    if (take > 0) result.push({ ...row, qty: take });
    remaining -= take;
    if (remaining === 0) break;
  }
  if (remaining > 0)
    throw inventoryError(
      'INSUFFICIENT_STOCK',
      'Eligible stock cannot satisfy the entire line.',
    );
  return result;
}
