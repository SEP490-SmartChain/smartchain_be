export interface WarehouseSalesVelocity {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly region: string;
  readonly total30DaySold: number;
  readonly dailyVelocity: number;
  readonly regionalShare: number;
  readonly sampleSize: number;
}

export interface SkuSalesVelocitySummary {
  readonly tenantId: string;
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  readonly windowStart: Date;
  readonly windowEnd: Date;
  readonly horizonDays: number;
  readonly totalVelocity: number;
  readonly total30DaySold: number;
  readonly warehouses: readonly WarehouseSalesVelocity[];
  readonly hasSufficientHistory: boolean;
  readonly modelVersion: string;
}

export interface WarehouseAllocationItem {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly region: string;
  readonly dailyVelocity: number;
  readonly sharePercent: number;
  readonly suggestedQty: number;
  readonly cappedByExpiry: boolean;
  readonly maxSellableBeforeExpiry: number | null;
  readonly redistributedQty: number;
}

export interface AllocationSuggestionResult {
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  readonly totalQuantity: number;
  readonly declaredExpiryOn: string | null;
  readonly daysUntilExpiry: number | null;
  readonly hasSufficientHistory: boolean;
  readonly basis: 'HISTORICAL_VELOCITY_30D' | 'CONFIGURED_REGIONAL_BASELINE';
  readonly allocations: readonly WarehouseAllocationItem[];
  readonly warnings: readonly string[];
  readonly unallocatedQuantity: number;
}

export interface RunningLowItem {
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly region: string;
  readonly availableStock: number;
  readonly dailyVelocity: number;
  readonly daysOfStockLeft: number;
  readonly thresholdDays: number;
  readonly transitDays: number;
  readonly bufferDays: number;
  readonly suggestedReplenishmentQty: number;
  readonly urgencyLevel: 'CRITICAL' | 'WARNING' | 'HEALTHY';
}

export interface LowStockSummary {
  readonly tenantId: string;
  readonly businessDate: string;
  readonly totalRunningLowSkus: number;
  readonly items: readonly RunningLowItem[];
}

export const MODEL_VERSION_30D_BASELINE = 'FORMULA_30D';

export const DEFAULT_REGIONAL_SHARE: Readonly<Record<string, number>> = {
  NORTH: 0.45,
  SOUTH: 0.4,
  CENTRAL: 0.15,
};

export const DEFAULT_REPLENISHMENT_COVERAGE_DAYS = 14;
