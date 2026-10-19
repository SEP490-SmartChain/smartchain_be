import {
  AllocationSuggestionResult,
  DEFAULT_REGIONAL_SHARE,
  DEFAULT_REPLENISHMENT_COVERAGE_DAYS,
} from './allocation-suggestion.types';
import { businessDate, remainingCalendarDays } from './expiry-level';
import { inventoryError } from './inventory-operation.errors';

export interface WarehouseVelocityInput {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly region: string;
  readonly total30DaySold: number;
  readonly availableStock?: number;
  readonly transitDays?: number;
  readonly minOutboundDays?: number;
}

export interface ComputedWarehouseShare {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly region: string;
  readonly total30DaySold: number;
  readonly dailyVelocity: number;
  readonly share: number;
}

export function computeWarehouseShares(
  warehouses: readonly WarehouseVelocityInput[],
  sufficientHistory?: boolean,
  regionalBaseline: Readonly<Record<string, number>> = DEFAULT_REGIONAL_SHARE,
): {
  readonly shares: readonly ComputedWarehouseShare[];
  readonly hasSufficientHistory: boolean;
} {
  if (warehouses.length === 0) {
    return { shares: [], hasSufficientHistory: false };
  }

  const totalSold = warehouses.reduce(
    (sum, item) => sum + Math.max(0, item.total30DaySold),
    0,
  );
  const hasSufficientHistory = (sufficientHistory ?? true) && totalSold > 0;

  if (hasSufficientHistory) {
    const rawShares = warehouses.map((w) => {
      const sold = Math.max(0, w.total30DaySold);
      const dailyVelocity = sold / 30;
      const share = sold / totalSold;
      return {
        warehouseId: w.warehouseId,
        warehouseCode: w.warehouseCode,
        warehouseName: w.warehouseName,
        region: w.region.toUpperCase(),
        total30DaySold: sold,
        dailyVelocity,
        share,
      };
    });
    return { shares: rawShares, hasSufficientHistory: true };
  }

  // Insufficient history: use configured regional baseline
  const byRegion = new Map<string, WarehouseVelocityInput[]>();
  for (const w of warehouses) {
    const reg = w.region.toUpperCase();
    const existing = byRegion.get(reg) ?? [];
    existing.push(w);
    byRegion.set(reg, existing);
  }

  let totalWeight = 0;
  const weights: { warehouse: WarehouseVelocityInput; weight: number }[] = [];

  for (const [region, list] of byRegion.entries()) {
    const regionWeight = regionalBaseline[region] ?? 0;
    const perWarehouseWeight = regionWeight / list.length;
    for (const item of list) {
      weights.push({ warehouse: item, weight: perWarehouseWeight });
      totalWeight += perWarehouseWeight;
    }
  }

  const shares: ComputedWarehouseShare[] = weights.map(
    ({ warehouse, weight }) => ({
      warehouseId: warehouse.warehouseId,
      warehouseCode: warehouse.warehouseCode,
      warehouseName: warehouse.warehouseName,
      region: warehouse.region.toUpperCase(),
      total30DaySold: Math.max(0, warehouse.total30DaySold),
      dailyVelocity: Math.max(0, warehouse.total30DaySold) / 30,
      share: totalWeight > 0 ? weight / totalWeight : 1 / warehouses.length,
    }),
  );

  return { shares, hasSufficientHistory: false };
}

export function computeAllocationSuggestion(params: {
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  readonly totalQuantity: number;
  readonly declaredExpiryOn: Date | string | null;
  readonly now?: Date;
  readonly warehouses: readonly WarehouseVelocityInput[];
  readonly hasSufficientHistory?: boolean;
  readonly regionalBaseline?: Readonly<Record<string, number>>;
}): AllocationSuggestionResult {
  const { productId, sku, productName, totalQuantity } = params;
  if (!Number.isSafeInteger(totalQuantity) || totalQuantity <= 0)
    throw inventoryError(
      'INVALID_QUANTITY',
      'Quantity must be a positive integer.',
    );
  const { shares, hasSufficientHistory } = computeWarehouseShares(
    params.warehouses,
    params.hasSufficientHistory,
    params.regionalBaseline,
  );
  const formattedExpiry =
    params.declaredExpiryOn instanceof Date
      ? params.declaredExpiryOn.toISOString().slice(0, 10)
      : params.declaredExpiryOn;
  if (
    formattedExpiry &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(formattedExpiry) ||
      !Number.isFinite(Date.parse(formattedExpiry)) ||
      new Date(formattedExpiry).toISOString().slice(0, 10) !== formattedExpiry)
  )
    throw inventoryError(
      'INVALID_DATE',
      'Expiry must be an ISO calendar date.',
    );
  const daysUntilExpiry = formattedExpiry
    ? Math.max(
        0,
        remainingCalendarDays(
          formattedExpiry,
          businessDate(params.now ?? new Date()),
        ),
      )
    : null;
  const warnings: string[] = [];
  if (!hasSufficientHistory) warnings.push('INSUFFICIENT_HISTORY');
  if (!shares.length) warnings.push('NO_ELIGIBLE_WAREHOUSES');
  if (daysUntilExpiry === 0) warnings.push('EXPIRED_OR_TODAY');
  // Largest remainder allocation keeps integer counts exact without concentrating rounding errors.
  const rows = shares.map((share) => {
    const input = params.warehouses.find(
      (w) => w.warehouseId === share.warehouseId,
    );
    const sellingDays =
      daysUntilExpiry === null
        ? null
        : Math.max(
            0,
            daysUntilExpiry -
              (input?.transitDays ?? 0) -
              (input?.minOutboundDays ?? 0),
          );
    const maxSellable =
      sellingDays === 0
        ? 0
        : daysUntilExpiry !== null && hasSufficientHistory
          ? Math.max(
              0,
              Math.floor(
                share.dailyVelocity * (sellingDays ?? 0) -
                  (input?.availableStock ?? 0),
              ),
            )
          : null;
    const exact = totalQuantity * share.share;
    return {
      ...share,
      initial: Math.floor(exact),
      remainder: exact - Math.floor(exact),
      qty: 0,
      maxSellable,
      redistributedQty: 0,
      cappedByExpiry: false,
    };
  });
  let rounding = totalQuantity - rows.reduce((sum, w) => sum + w.initial, 0);
  for (const row of [...rows].sort(
    (a, b) =>
      b.remainder - a.remainder || a.warehouseId.localeCompare(b.warehouseId),
  )) {
    if (rounding <= 0) break;
    row.initial++;
    rounding--;
  }
  for (const row of rows) {
    row.qty = Math.min(row.initial, row.maxSellable ?? row.initial);
    row.cappedByExpiry = row.qty < row.initial;
  }
  let excess = totalQuantity - rows.reduce((sum, w) => sum + w.qty, 0);
  for (const row of [...rows].sort(
    (a, b) =>
      (hasSufficientHistory
        ? b.dailyVelocity - a.dailyVelocity
        : b.share - a.share) || a.warehouseId.localeCompare(b.warehouseId),
  )) {
    if (excess <= 0) break;
    if (row.share <= 0) continue;
    const add = Math.min(
      excess,
      Math.max(0, (row.maxSellable ?? row.qty + excess) - row.qty),
    );
    row.qty += add;
    row.redistributedQty += add;
    excess -= add;
  }
  if (excess > 0) warnings.push('UNALLOCATED_EXPIRY_CAPACITY');
  return {
    productId,
    sku,
    productName,
    totalQuantity,
    declaredExpiryOn: formattedExpiry,
    daysUntilExpiry,
    hasSufficientHistory,
    basis: hasSufficientHistory
      ? 'HISTORICAL_VELOCITY_30D'
      : 'CONFIGURED_REGIONAL_BASELINE',
    unallocatedQuantity: excess,
    allocations: rows.map((row) => ({
      warehouseId: row.warehouseId,
      warehouseCode: row.warehouseCode,
      warehouseName: row.warehouseName,
      region: row.region,
      dailyVelocity: row.dailyVelocity,
      sharePercent: row.share * 100,
      suggestedQty: row.qty,
      cappedByExpiry: row.cappedByExpiry,
      maxSellableBeforeExpiry: row.maxSellable,
      redistributedQty: row.redistributedQty,
    })),
    warnings,
  };
}

export function calculateDaysOfCover(
  availableStock: number,
  dailyVelocity: number,
): number {
  if (dailyVelocity <= 0) {
    return availableStock > 0 ? 9999 : 0;
  }
  return Math.max(0, availableStock) / dailyVelocity;
}

export function computeSuggestedReplenishment(params: {
  readonly availableStock: number;
  readonly dailyVelocity: number;
  readonly thresholdDays: number;
  readonly targetCoverDays?: number;
}): number {
  const { availableStock, dailyVelocity, thresholdDays } = params;
  const targetCoverDays =
    params.targetCoverDays ?? DEFAULT_REPLENISHMENT_COVERAGE_DAYS;

  if (dailyVelocity <= 0) {
    return 0;
  }

  const targetStock = dailyVelocity * (thresholdDays + targetCoverDays);
  const deficit = targetStock - Math.max(0, availableStock);
  return deficit > 0 ? Math.ceil(deficit) : 0;
}
