import 'reflect-metadata';
import {
  calculateDaysOfCover,
  computeAllocationSuggestion,
  computeSuggestedReplenishment,
  computeWarehouseShares,
  type WarehouseVelocityInput,
} from './allocation-calculator';

describe('AllocationCalculator (BR-55, BR-56)', () => {
  const warehouses: readonly WarehouseVelocityInput[] = [
    {
      warehouseId: 'wh-north',
      warehouseCode: 'WH-HAN',
      warehouseName: 'Kho Hà Nội',
      region: 'NORTH',
      total30DaySold: 300, // 10 / day
    },
    {
      warehouseId: 'wh-south',
      warehouseCode: 'WH-SGN',
      warehouseName: 'Kho Sài Gòn',
      region: 'SOUTH',
      total30DaySold: 600, // 20 / day
    },
    {
      warehouseId: 'wh-central',
      warehouseCode: 'WH-DAD',
      warehouseName: 'Kho Đà Nẵng',
      region: 'CENTRAL',
      total30DaySold: 100, // 3.33 / day
    },
  ];

  describe('computeWarehouseShares', () => {
    it('computes proportional shares when historical data exists', () => {
      const { shares, hasSufficientHistory } =
        computeWarehouseShares(warehouses);
      expect(hasSufficientHistory).toBe(true);
      expect(shares).toHaveLength(3);

      const north = shares.find((s) => s.warehouseId === 'wh-north')!;
      const south = shares.find((s) => s.warehouseId === 'wh-south')!;
      const central = shares.find((s) => s.warehouseId === 'wh-central')!;

      expect(north.share).toBeCloseTo(0.3, 2); // 300 / 1000
      expect(south.share).toBeCloseTo(0.6, 2); // 600 / 1000
      expect(central.share).toBeCloseTo(0.1, 2); // 100 / 1000
    });

    it('uses configured regional baseline when there is no historical sales', () => {
      const zeroWarehouses = warehouses.map((w) => ({
        ...w,
        total30DaySold: 0,
      }));
      const { shares, hasSufficientHistory } =
        computeWarehouseShares(zeroWarehouses);

      expect(hasSufficientHistory).toBe(false);
      const north = shares.find((s) => s.warehouseId === 'wh-north')!;
      const south = shares.find((s) => s.warehouseId === 'wh-south')!;
      const central = shares.find((s) => s.warehouseId === 'wh-central')!;

      // Default baseline: NORTH 45%, SOUTH 40%, CENTRAL 15%
      expect(north.share).toBeCloseTo(0.45, 2);
      expect(south.share).toBeCloseTo(0.4, 2);
      expect(central.share).toBeCloseTo(0.15, 2);
    });
  });

  describe('computeAllocationSuggestion (BR-55)', () => {
    const baseParams = {
      productId: 'prod-001',
      sku: 'SKU-COSMETIC-01',
      productName: 'Son Dưỡng Hữu Cơ',
      totalQuantity: 1000,
      declaredExpiryOn: null,
      warehouses,
    };

    it('splits total quantity proportionally and preserves exact quantity conservation', () => {
      const result = computeAllocationSuggestion(baseParams);

      expect(result.hasSufficientHistory).toBe(true);
      expect(result.basis).toBe('HISTORICAL_VELOCITY_30D');
      expect(result.allocations).toHaveLength(3);

      const totalAllocated = result.allocations.reduce(
        (sum, a) => sum + a.suggestedQty,
        0,
      );
      expect(totalAllocated).toBe(1000);

      const north = result.allocations.find(
        (a) => a.warehouseId === 'wh-north',
      )!;
      const south = result.allocations.find(
        (a) => a.warehouseId === 'wh-south',
      )!;
      const central = result.allocations.find(
        (a) => a.warehouseId === 'wh-central',
      )!;

      expect(north.suggestedQty).toBe(300);
      expect(south.suggestedQty).toBe(600);
      expect(central.suggestedQty).toBe(100);
    });

    it('caps by remaining shelf-life demand and redistributes excess to faster-selling regions', () => {
      // Suppose expiry is in 10 days!
      // Central daily velocity = 3.3333 -> can only sell max 33 units before expiry!
      // North daily velocity = 10 -> can sell max 100 units before expiry!
      // South daily velocity = 20 -> can sell max 200 units before expiry!
      const now = new Date('2026-10-18T00:00:00.000Z');
      const declaredExpiryOn = new Date('2026-10-28T00:00:00.000Z'); // 10 days from now

      const result = computeAllocationSuggestion({
        ...baseParams,
        totalQuantity: 300,
        declaredExpiryOn,
        now,
      });

      // Tentative for 300 total:
      // North: 300 * 0.3 = 90 (cap is 100 -> ok)
      // South: 300 * 0.6 = 180 (cap is 200 -> ok)
      // Central: 300 * 0.1 = 30 (cap is 33 -> ok)
      expect(
        result.allocations.reduce((sum, a) => sum + a.suggestedQty, 0),
      ).toBe(300);

      // Now suppose Central had tentative 40 (if total was 400), but cap is only 33!
      const cappedResult = computeAllocationSuggestion({
        ...baseParams,
        totalQuantity: 400,
        declaredExpiryOn,
        now,
      });

      const centralAlloc = cappedResult.allocations.find(
        (a) => a.warehouseId === 'wh-central',
      )!;
      // Central can sell at most 33 units in 10 days
      expect(centralAlloc.suggestedQty).toBeLessThanOrEqual(33);
      expect(centralAlloc.cappedByExpiry).toBe(true);

      // Shelf-life capacity is a hard constraint; the remainder stays with the seller.
      const totalCappedAllocated = cappedResult.allocations.reduce(
        (sum, a) => sum + a.suggestedQty,
        0,
      );
      expect(totalCappedAllocated).toBe(333);
      expect(cappedResult.unallocatedQuantity).toBe(67);
      for (const row of cappedResult.allocations)
        expect(row.suggestedQty).toBeLessThanOrEqual(
          row.maxSellableBeforeExpiry!,
        );
    });

    it('does not allocate expired lots even without history', () => {
      const result = computeAllocationSuggestion({
        ...baseParams,
        warehouses: warehouses.map((w) => ({ ...w, total30DaySold: 0 })),
        declaredExpiryOn: '2026-10-19',
        now: new Date('2026-10-19T05:00:00Z'),
      });
      expect(result.allocations.every((w) => w.suggestedQty === 0)).toBe(true);
      expect(result.unallocatedQuantity).toBe(1000);
    });
    it('subtracts stock, transit and outbound buffer from capacity', () => {
      const result = computeAllocationSuggestion({
        ...baseParams,
        totalQuantity: 100,
        warehouses: [
          {
            ...warehouses[0]!,
            availableStock: 50,
            transitDays: 2,
            minOutboundDays: 3,
          },
        ],
        declaredExpiryOn: '2026-10-29',
        now: new Date('2026-10-19T05:00:00Z'),
      });
      expect(result.allocations[0]!.suggestedQty).toBe(0);
      expect(result.unallocatedQuantity).toBe(100);
    });
    it('uses business calendar dates and conserves small integer quantities', () => {
      const result = computeAllocationSuggestion({
        ...baseParams,
        totalQuantity: 2,
        declaredExpiryOn: '2026-10-21',
        now: new Date('2026-10-19T18:00:00Z'),
      });
      expect(result.daysUntilExpiry).toBe(1);
      expect(
        result.allocations.reduce((sum, w) => sum + w.suggestedQty, 0),
      ).toBe(2);
    });
    it('discloses insufficient samples despite nonzero sales', () => {
      const result = computeAllocationSuggestion({
        ...baseParams,
        hasSufficientHistory: false,
      });
      expect(result.basis).toBe('CONFIGURED_REGIONAL_BASELINE');
      expect(
        result.allocations.find((w) => w.region === 'NORTH')?.suggestedQty,
      ).toBe(450);
    });

    it('handles products with insufficient history using configured regional baseline', () => {
      const zeroWarehouses = warehouses.map((w) => ({
        ...w,
        total30DaySold: 0,
      }));
      const result = computeAllocationSuggestion({
        ...baseParams,
        totalQuantity: 1000,
        warehouses: zeroWarehouses,
      });

      expect(result.hasSufficientHistory).toBe(false);
      expect(result.basis).toBe('CONFIGURED_REGIONAL_BASELINE');

      const north = result.allocations.find(
        (a) => a.warehouseId === 'wh-north',
      )!;
      const south = result.allocations.find(
        (a) => a.warehouseId === 'wh-south',
      )!;
      const central = result.allocations.find(
        (a) => a.warehouseId === 'wh-central',
      )!;

      expect(north.suggestedQty).toBe(450); // 45%
      expect(south.suggestedQty).toBe(400); // 40%
      expect(central.suggestedQty).toBe(150); // 15%
      expect(
        result.allocations.reduce((sum, a) => sum + a.suggestedQty, 0),
      ).toBe(1000);
    });
    it('never sends short-life lots on an infeasible route, including without history', () => {
      const result = computeAllocationSuggestion({
        ...baseParams,
        declaredExpiryOn: '2026-10-21',
        now: new Date('2026-10-19T05:00:00Z'),
        warehouses: warehouses.map((w) => ({
          ...w,
          total30DaySold: 0,
          transitDays: w.region === 'NORTH' ? 3 : 0,
        })),
      });
      expect(
        result.allocations.find((w) => w.region === 'NORTH')?.suggestedQty,
      ).toBe(0);
      expect(
        result.allocations.reduce((sum, w) => sum + w.suggestedQty, 0),
      ).toBe(1000);
      expect(result.unallocatedQuantity).toBe(0);
      expect(
        result.allocations.find((w) => w.region === 'SOUTH')?.suggestedQty,
      ).toBe(850);
    });
  });

  describe('Low-Stock Calculations (BR-56)', () => {
    it('calculates days of cover accurately', () => {
      // 100 units in stock, sells 10/day -> 10 days
      expect(calculateDaysOfCover(100, 10)).toBe(10);
      // 50 units in stock, sells 20/day -> 2.5 days
      expect(calculateDaysOfCover(50, 20)).toBe(2.5);
      expect(calculateDaysOfCover(139, 20)).toBeLessThan(7);
      // 0 stock -> 0 days
      expect(calculateDaysOfCover(0, 5)).toBe(0);
      // 0 velocity -> 9999 days (no sales)
      expect(calculateDaysOfCover(100, 0)).toBe(9999);
    });

    it('computes suggested replenishment quantity based on threshold and target coverage', () => {
      // Velocity = 10/day
      // Transit = 2 days, Buffer = 5 days -> Threshold = 7 days
      // Target cover = 14 days -> Total horizon needed = 21 days = 210 units
      // Current available stock = 30 units
      // Deficit = 210 - 30 = 180 units
      const replenishment = computeSuggestedReplenishment({
        availableStock: 30,
        dailyVelocity: 10,
        thresholdDays: 7,
        targetCoverDays: 14,
      });
      expect(replenishment).toBe(180);

      // If available stock is already healthy (e.g. 300 units)
      const healthyReplenishment = computeSuggestedReplenishment({
        availableStock: 300,
        dailyVelocity: 10,
        thresholdDays: 7,
        targetCoverDays: 14,
      });
      expect(healthyReplenishment).toBe(0);
    });
  });
});
