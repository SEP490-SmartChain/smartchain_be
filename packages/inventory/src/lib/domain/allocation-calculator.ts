import {
  AllocationSuggestionResult,
  DEFAULT_REGIONAL_SHARE,
  DEFAULT_REPLENISHMENT_COVERAGE_DAYS,
  WarehouseAllocationItem,
} from './allocation-suggestion.types';

export interface WarehouseVelocityInput {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly region: string;
  readonly total30DaySold: number;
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
  const hasSufficientHistory = totalSold > 0;

  if (hasSufficientHistory) {
    const rawShares = warehouses.map((w) => {
      const sold = Math.max(0, w.total30DaySold);
      const dailyVelocity = Number((sold / 30).toFixed(4));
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
    const regionWeight = DEFAULT_REGIONAL_SHARE[region] ?? 0.2;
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
      total30DaySold: 0,
      dailyVelocity: 0,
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
}): AllocationSuggestionResult {
  const { productId, sku, productName, totalQuantity } = params;
  const now = params.now ?? new Date();

  if (totalQuantity <= 0) {
    throw new Error('Total quantity must be greater than zero');
  }

  const warnings: string[] = [];
  const { shares, hasSufficientHistory } = computeWarehouseShares(
    params.warehouses,
  );

  if (shares.length === 0) {
    return {
      productId,
      sku,
      productName,
      totalQuantity,
      declaredExpiryOn: null,
      daysUntilExpiry: null,
      hasSufficientHistory: false,
      basis: 'CONFIGURED_REGIONAL_BASELINE',
      allocations: [],
      warnings: ['No active warehouses available for allocation'],
    };
  }

  let daysUntilExpiry: number | null = null;
  let formattedExpiry: string | null = null;

  if (params.declaredExpiryOn) {
    const expiryDate =
      typeof params.declaredExpiryOn === 'string'
        ? new Date(params.declaredExpiryOn)
        : params.declaredExpiryOn;
    formattedExpiry = expiryDate.toISOString().slice(0, 10);
    const diffMs = expiryDate.getTime() - now.getTime();
    daysUntilExpiry = Math.max(0, Math.floor(diffMs / (24 * 60 * 60 * 1000)));

    if (daysUntilExpiry <= 0) {
      warnings.push('Declared expiry date is today or in the past');
    }
  }

  // Step 1: Initial share-based distribution
  const tentative = shares.map((s) => {
    const initialQty = Math.round(totalQuantity * s.share);
    return {
      ...s,
      initialQty,
      allocatedQty: initialQty,
      cappedByExpiry: false,
      maxSellable: null as number | null,
      redistributedQty: 0,
    };
  });

  // Adjust rounding discrepancy so tentative sum equals totalQuantity exactly
  const initialSum = tentative.reduce((sum, item) => sum + item.initialQty, 0);
  const diff = totalQuantity - initialSum;
  if (diff !== 0 && tentative.length > 0) {
    // Add discrepancy to highest velocity / highest share warehouse
    tentative.sort((a, b) => b.share - a.share);
    tentative[0]!.initialQty = Math.max(0, tentative[0]!.initialQty + diff);
    tentative[0]!.allocatedQty = tentative[0]!.initialQty;
  }

  // Step 2: Shelf-life cap (BR-55: capped by remaining shelf-life demand)
  let totalExcess = 0;
  if (daysUntilExpiry !== null && hasSufficientHistory) {
    for (const item of tentative) {
      if (item.dailyVelocity > 0) {
        // max sellable before expiry = daily velocity * days until expiry
        const maxSellable = Math.max(
          0,
          Math.floor(item.dailyVelocity * daysUntilExpiry),
        );
        item.maxSellable = maxSellable;

        if (item.allocatedQty > maxSellable) {
          const excess = item.allocatedQty - maxSellable;
          item.allocatedQty = maxSellable;
          item.cappedByExpiry = true;
          totalExcess += excess;
        }
      }
    }
  }

  // Step 3: Redistribute excess to faster-selling regions/warehouses
  if (totalExcess > 0) {
    // Find eligible warehouses (not capped by expiry)
    const eligible = tentative.filter((w) => !w.cappedByExpiry);

    if (eligible.length > 0) {
      const eligibleVelocitySum = eligible.reduce(
        (sum, w) => sum + w.dailyVelocity,
        0,
      );

      // Sort by velocity descending (faster-selling first)
      eligible.sort((a, b) => b.dailyVelocity - a.dailyVelocity);

      let excessLeft = totalExcess;
      for (const recipient of eligible) {
        if (excessLeft <= 0) break;
        const weight =
          eligibleVelocitySum > 0
            ? recipient.dailyVelocity / eligibleVelocitySum
            : 1 / eligible.length;
        const addQty = Math.min(excessLeft, Math.round(totalExcess * weight));

        // Check if recipient has a cap that could be breached
        if (recipient.maxSellable !== null) {
          const room = Math.max(
            0,
            recipient.maxSellable - recipient.allocatedQty,
          );
          const effectiveAdd = Math.min(addQty, room);
          recipient.allocatedQty += effectiveAdd;
          recipient.redistributedQty += effectiveAdd;
          excessLeft -= effectiveAdd;
        } else {
          recipient.allocatedQty += addQty;
          recipient.redistributedQty += addQty;
          excessLeft -= addQty;
        }
      }

      // If any excess remains (all eligible capped), place in highest velocity warehouse with a warning
      if (excessLeft > 0) {
        eligible[0]!.allocatedQty += excessLeft;
        eligible[0]!.redistributedQty += excessLeft;
        warnings.push(
          'Total quantity exceeds projected regional capacity before expiration; excess allocated to fastest-selling warehouse.',
        );
      }
    } else {
      // All warehouses capped!
      tentative.sort((a, b) => b.dailyVelocity - a.dailyVelocity);
      tentative[0]!.allocatedQty += totalExcess;
      tentative[0]!.redistributedQty += totalExcess;
      warnings.push(
        'All warehouses are capped by expiry; excess quantity assigned to primary warehouse.',
      );
    }
  }

  // Step 4: Final exact conservation check
  const finalSum = tentative.reduce((sum, item) => sum + item.allocatedQty, 0);
  const finalDiff = totalQuantity - finalSum;
  if (finalDiff !== 0 && tentative.length > 0) {
    tentative.sort((a, b) => b.allocatedQty - a.allocatedQty);
    tentative[0]!.allocatedQty = Math.max(
      0,
      tentative[0]!.allocatedQty + finalDiff,
    );
  }

  // Map to final output
  const allocations: WarehouseAllocationItem[] = tentative.map((item) => ({
    warehouseId: item.warehouseId,
    warehouseCode: item.warehouseCode,
    warehouseName: item.warehouseName,
    region: item.region,
    dailyVelocity: Number(item.dailyVelocity.toFixed(2)),
    sharePercent: Number((item.share * 100).toFixed(1)),
    suggestedQty: item.allocatedQty,
    cappedByExpiry: item.cappedByExpiry,
    maxSellableBeforeExpiry: item.maxSellable,
    redistributedQty: item.redistributedQty,
  }));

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
    allocations,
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
  return Number((Math.max(0, availableStock) / dailyVelocity).toFixed(1));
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
