import { ApplicationError } from '@orca/shared';

export interface AllocationDemand {
  readonly id: string;
  readonly productId: string;
  readonly qty: number;
  readonly unitValueVnd: string;
}
export interface WarehouseSupply {
  readonly id: string;
  readonly rank: number;
  readonly stock: Readonly<Record<string, number>>;
}
export interface PlannedParcel {
  readonly warehouseId: string;
  readonly lines: readonly {
    readonly itemId: string;
    readonly productId: string;
    readonly qty: number;
  }[];
}
export type AllocationPlan =
  | {
      readonly status: 'BACKORDER' | 'MANUAL_REVIEW';
      readonly parcels: readonly [];
    }
  | {
      readonly status: 'ALLOCATED';
      readonly parcels: readonly PlannedParcel[];
    };

/** BR-16: enumerate feasible subsets by size before distance. Never return partial holds. */
export function planWarehouses(
  demand: readonly AllocationDemand[],
  supply: readonly WarehouseSupply[],
): AllocationPlan {
  if (
    !demand.length ||
    demand.some((d) => !Number.isSafeInteger(d.qty) || d.qty < 1)
  )
    throw allocationError(
      'INVALID_DEMAND',
      'Positive item quantities are required.',
      'VALIDATION',
    );
  const ranked = [...supply].sort(
    (a, b) => a.rank - b.rank || a.id.localeCompare(b.id),
  );
  const sufficient = (warehouses: readonly WarehouseSupply[]) =>
    demand.every(
      (d) =>
        warehouses.reduce((sum, w) => sum + (w.stock[d.productId] ?? 0), 0) >=
        d.qty,
    );
  if (!sufficient(ranked)) return { status: 'BACKORDER', parcels: [] };
  let chosen: WarehouseSupply[] | undefined;
  for (let size = 1; size <= 3 && !chosen; size++) {
    const visit = (start: number, subset: WarehouseSupply[]): void => {
      if (chosen) return;
      if (subset.length === size) {
        if (sufficient(subset)) chosen = [...subset];
        return;
      }
      for (let i = start; i < ranked.length; i++) {
        const warehouse = ranked[i];
        if (warehouse) visit(i + 1, [...subset, warehouse]);
        if (chosen) return;
      }
    };
    visit(0, []);
  }
  if (!chosen) return { status: 'MANUAL_REVIEW', parcels: [] };
  const remaining = new Map(demand.map((d) => [d.id, d.qty]));
  const parcels: PlannedParcel[] = [];
  for (const warehouse of chosen) {
    const lines = [];
    for (const d of demand) {
      const qty = Math.min(
        remaining.get(d.id) ?? 0,
        warehouse.stock[d.productId] ?? 0,
      );
      if (qty > 0) {
        lines.push({ itemId: d.id, productId: d.productId, qty });
        remaining.set(d.id, (remaining.get(d.id) ?? 0) - qty);
      }
    }
    if (lines.length) parcels.push({ warehouseId: warehouse.id, lines });
  }
  return { status: 'ALLOCATED', parcels };
}

export function exactVnd(value: string): bigint {
  if (!/^\d+(?:\.0+)?$/.test(value))
    throw allocationError(
      'INVALID_MONEY',
      'Integer VND amounts are required.',
      'VALIDATION',
    );
  return BigInt(value.split('.')[0] ?? '0');
}

/** Bounded, deterministic subset search; quantity distribution within each subset is ranked greedy. */
export function allocationOptions(
  demand: readonly AllocationDemand[],
  supply: readonly WarehouseSupply[],
  limit = 256,
): readonly (readonly PlannedParcel[])[] {
  const options: PlannedParcel[][] = [];
  const ranked = [...supply].sort(
    (a, b) => a.rank - b.rank || a.id.localeCompare(b.id),
  );
  for (let size = 1; size <= 3 && options.length < limit; size++) {
    const visit = (start: number, subset: WarehouseSupply[]): void => {
      if (options.length >= limit) return;
      if (subset.length === size) {
        const plan = planWarehouses(demand, subset);
        if (plan.status === 'ALLOCATED' && plan.parcels.length === size)
          options.push([...plan.parcels]);
        return;
      }
      for (
        let index = start;
        index < ranked.length && options.length < limit;
        index++
      ) {
        const next = ranked[index];
        if (next) visit(index + 1, [...subset, next]);
      }
    };
    visit(0, []);
  }
  return options;
}

/** BR-54: round non-first merchandise shares to 1,000, first absorbs freight/residual. */
export function splitCod(
  totalVnd: string,
  buyerFreightVnd: string,
  values: readonly string[],
): string[] {
  const total = exactVnd(totalVnd),
    freight = exactVnd(buyerFreightVnd);
  const weights = values.map(exactVnd),
    sum = weights.reduce((a, b) => a + b, 0n);
  if (!weights.length || freight > total || (sum === 0n && total > freight))
    throw allocationError(
      'INVALID_COD',
      'COD allocation requires consistent merchandise values.',
      'VALIDATION',
    );
  const shares = weights.map((weight, index) =>
    index === 0 || sum === 0n
      ? 0n
      : ((((total - freight) * weight) / sum + 500n) / 1000n) * 1000n,
  );
  let tail = shares.reduce((a, b) => a + b, 0n);
  const tailBudget = ((total - freight) / 1000n) * 1000n;
  // Tiny collections can round several children above the parent; cap later shares deterministically.
  for (let i = shares.length - 1; tail > tailBudget && i > 0; i--) {
    const old = shares[i] ?? 0n;
    const reduce = old < tail - tailBudget ? old : tail - tailBudget;
    shares[i] = old - reduce;
    tail -= reduce;
  }
  shares[0] = total - tail;
  return shares.map(String);
}

export function allocationError(
  code: string,
  message: string,
  category:
    | 'VALIDATION'
    | 'CONFLICT'
    | 'AUTHORIZATION'
    | 'NOT_FOUND'
    | 'BUSINESS_RULE' = 'CONFLICT',
): ApplicationError {
  return new ApplicationError({
    category,
    code: `ALLOCATION.${code}`,
    message,
    messageKey: 'common.conflict',
  });
}
