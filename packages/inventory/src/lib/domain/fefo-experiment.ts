import { isAllocatable, planFefo, type AllocationCandidate } from './fefo-plan';

/**
 * SS-1152 FEFO vs FIFO write-off experiment.
 *
 * This is a simulator with explicit assumptions, not a production allocation policy:
 * - one warehouse, one bin per lot, integer units, date-only calendar (UTC date strings);
 * - each simulated day runs in a fixed order: expiry sweep → arrivals → demand → invariant check;
 * - FEFO uses the real production selector (`planFefo` + `isAllocatable`); FIFO is a comparator arm
 *   that only changes selection order, never the production policy;
 * - shortage is recorded explicitly and never silently dropped from the denominator.
 */
export interface LotSpec {
  readonly lotCode: string;
  readonly receivedDay: number;
  readonly expiryDay: number | null;
  readonly qty: number;
}
export interface ArrivalSpec {
  readonly day: number;
  readonly lotCode: string;
  readonly receivedDay: number;
  readonly expiryDay: number | null;
  readonly qty: number;
}
export interface SkuSpec {
  readonly sku: string;
  readonly trackExpiry: boolean;
  readonly minOutboundDays: number;
  readonly lots: readonly LotSpec[];
  readonly arrivals: readonly ArrivalSpec[];
  readonly demand: readonly number[];
}
export interface ExperimentConfig {
  readonly seed: number;
  readonly horizonDays: number;
  readonly skus: readonly SkuSpec[];
}
export type SelectionOrder = 'FEFO' | 'FIFO';
export interface ArmTotals {
  openingUnits: number;
  receivedUnits: number;
  fulfilledUnits: number;
  unfulfilledUnits: number;
  expiredUnits: number;
  endingEligibleUnits: number;
  endingExpiredUnits: number;
}
export interface ArmResult {
  readonly order: SelectionOrder;
  readonly totals: ArmTotals;
  readonly bySku: Readonly<Record<string, ArmTotals>>;
  readonly days: number;
}

const EPOCH = '2026-01-01';
const DAY_MS = 86_400_000;

/** Date-only calendar: no host timezone is involved. */
export function dayToDate(day: number): string {
  return new Date(Date.parse(`${EPOCH}T00:00:00Z`) + day * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function emptyTotals(): ArmTotals {
  return {
    openingUnits: 0,
    receivedUnits: 0,
    fulfilledUnits: 0,
    unfulfilledUnits: 0,
    expiredUnits: 0,
    endingEligibleUnits: 0,
    endingExpiredUnits: 0,
  };
}

interface HeldLot {
  lotCode: string;
  receivedDay: number;
  expiryDay: number | null;
  qty: number;
}

/** A lot is only available to demand from the day it was received (timeline semantics). */
export function isReceivedBy(
  lot: { receivedDay: number },
  day: number,
): boolean {
  return lot.receivedDay <= day;
}

function candidate(
  lot: HeldLot,
  day: number,
  sku: SkuSpec,
): AllocationCandidate {
  return {
    id: `stock:${sku.sku}:${lot.lotCode}`,
    lotId: `lot:${sku.sku}:${lot.lotCode}`,
    binId: `bin:${sku.sku}:${lot.lotCode}`,
    availableQty: lot.qty,
    expiresOn: lot.expiryDay === null ? null : dayToDate(lot.expiryDay),
    firstReceivedAt: new Date(
      Date.parse(`${EPOCH}T00:00:00Z`) + lot.receivedDay * DAY_MS,
    ),
    trackExpiry: sku.trackExpiry,
    lotStatus: 'SELLABLE',
    stockState: 'SELLABLE',
    activePosition: true,
    storageZone: true,
    minOutboundDays: sku.minOutboundDays,
    localDate: dayToDate(day),
  };
}

/** Receipt-order comparator for the experiment arm only; same output contract as `planFefo`. */
export function planFifo(
  candidates: readonly AllocationCandidate[],
  qty: number,
): readonly { readonly lotId: string; readonly qty: number }[] {
  const ordered = [...candidates].sort(
    (a, b) =>
      a.firstReceivedAt.getTime() - b.firstReceivedAt.getTime() ||
      a.lotId.localeCompare(b.lotId) ||
      a.id.localeCompare(b.id),
  );
  let remaining = qty;
  const result: { lotId: string; qty: number }[] = [];
  for (const row of ordered) {
    const take = Math.min(remaining, row.availableQty);
    if (take > 0) result.push({ lotId: row.lotId, qty: take });
    remaining -= take;
    if (remaining === 0) break;
  }
  return result;
}

function select(
  order: SelectionOrder,
  candidates: readonly AllocationCandidate[],
  qty: number,
  trackExpiry: boolean,
): readonly { readonly lotId: string; readonly qty: number }[] {
  if (order === 'FIFO') return planFifo(candidates, qty);
  return planFefo(candidates, qty, trackExpiry);
}

export function runArm(
  config: ExperimentConfig,
  order: SelectionOrder,
): ArmResult {
  const totals = emptyTotals();
  const bySku: Record<string, ArmTotals> = {};
  for (const sku of config.skus) {
    // Lots are physically held from the start but only sellable from their receipt day.
    const held: HeldLot[] = sku.lots.map((lot) => ({
      lotCode: lot.lotCode,
      receivedDay: lot.receivedDay,
      expiryDay: lot.expiryDay,
      qty: lot.qty,
    }));
    const counts = emptyTotals();
    counts.openingUnits = held.reduce((sum, lot) => sum + lot.qty, 0);
    const demandDays = Math.max(config.horizonDays, sku.demand.length);
    for (let day = 0; day < demandDays; day += 1) {
      // 1. Expiry sweep for expiry-tracked lots at the start of the day (expiry day still sellable).
      if (sku.trackExpiry)
        for (const lot of held)
          if (lot.expiryDay !== null && lot.expiryDay < day) {
            counts.expiredUnits += lot.qty;
            lot.qty = 0;
          }
      // 2. Arrivals received during the day.
      for (const arrival of sku.arrivals)
        if (arrival.day === day) {
          counts.receivedUnits += arrival.qty;
          held.push({
            lotCode: arrival.lotCode,
            receivedDay: arrival.receivedDay,
            expiryDay: arrival.expiryDay,
            qty: arrival.qty,
          });
        }
      // 3. Demand, filled only from eligible stock by the arm's selection order.
      const demand = sku.demand[day] ?? 0;
      if (demand > 0) {
        const candidates = held
          .filter((lot) => lot.qty > 0 && isReceivedBy(lot, day))
          .map((lot) => candidate(lot, day, sku))
          .filter((row) => isAllocatable(row));
        const available = candidates.reduce(
          (sum, row) => sum + row.availableQty,
          0,
        );
        const fillable = Math.min(demand, available);
        if (fillable > 0)
          for (const take of select(
            order,
            candidates,
            fillable,
            sku.trackExpiry,
          )) {
            const lot = held.find(
              (row) => `lot:${sku.sku}:${row.lotCode}` === take.lotId,
            );
            if (!lot || lot.qty < take.qty)
              throw new Error('Selection returned an impossible quantity.');
            lot.qty -= take.qty;
            counts.fulfilledUnits += take.qty;
          }
        counts.unfulfilledUnits += demand - fillable;
      }
      // 4. Invariant check after every simulated day.
      if (held.some((lot) => lot.qty < 0))
        throw new Error('Negative stock after a simulated day.');
    }
    for (const lot of held) {
      if (lot.qty === 0) continue;
      const lastDay = demandDays;
      if (sku.trackExpiry && lot.expiryDay !== null && lot.expiryDay < lastDay)
        counts.endingExpiredUnits += lot.qty;
      else counts.endingEligibleUnits += lot.qty;
    }
    assertConservation(counts, sku.sku);
    for (const key of Object.keys(counts) as (keyof ArmTotals)[])
      totals[key] += counts[key];
    bySku[sku.sku] = counts;
  }
  assertConservation(totals, 'all SKUs');
  return { order, totals, bySku, days: config.horizonDays };
}

export function assertConservation(totals: ArmTotals, label: string): void {
  const left = totals.openingUnits + totals.receivedUnits;
  const right =
    totals.fulfilledUnits +
    totals.expiredUnits +
    totals.endingEligibleUnits +
    totals.endingExpiredUnits;
  if (left !== right)
    throw new Error(
      `Conservation failed for ${label}: ${left} supplied vs ${right} accounted.`,
    );
}

/** Deterministic pseudo-random generator so an arm can be replayed exactly from its seed. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
}

/** Same arrivals/demand/clock for both arms; only the seed of the dataset changes. */
export function synthesizeConfig(seed: number, orders = 40): ExperimentConfig {
  const random = seededRandom(seed);
  const skus: SkuSpec[] = [];
  const lotsPerSku = 4;
  const horizonDays = Math.max(30, orders);
  for (let index = 0; index < 3; index += 1) {
    const lots: LotSpec[] = [];
    for (let lot = 0; lot < lotsPerSku; lot += 1) {
      const receivedDay = Math.floor(random() * 10);
      // Receipt order and expiry order are deliberately decorrelated.
      const expiryDay = receivedDay + 4 + Math.floor(random() * 20);
      lots.push({
        lotCode: `L${index}-${lot}`,
        receivedDay,
        expiryDay,
        qty: 20 + Math.floor(random() * 40),
      });
    }
    const demand: number[] = [];
    for (let day = 0; day < horizonDays; day += 1)
      demand.push(random() < 0.35 ? 0 : 1 + Math.floor(random() * 12));
    skus.push({
      sku: index === 2 ? `SKU-NONEXP-${seed}` : `SKU-EXP-${seed}-${index}`,
      trackExpiry: index !== 2,
      minOutboundDays: index === 1 ? 3 : 0,
      lots,
      arrivals: [
        {
          day: 5,
          lotCode: `L${index}-A5`,
          receivedDay: 5,
          expiryDay: index === 2 ? null : 12 + Math.floor(random() * 12),
          qty: 30 + Math.floor(random() * 30),
        },
      ],
      demand,
    });
  }
  return { seed, horizonDays, skus };
}
