import { inventoryError } from './inventory-operation.errors';

export interface FefoCandidate {
  readonly id: string;
  readonly lotId: string;
  readonly binId: string;
  readonly availableQty: number;
  readonly expiresOn: string | null;
  readonly firstReceivedAt: Date;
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
