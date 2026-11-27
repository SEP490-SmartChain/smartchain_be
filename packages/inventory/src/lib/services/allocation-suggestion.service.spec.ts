import { PrismaService, type OrcaRlsContext } from '@orca/db';

import type { InventoryClock } from '../adapters/inventory-clock';
import { AllocationSuggestionService } from './allocation-suggestion.service';
import type { SalesVelocityService } from './sales-velocity.service';

const tenantId = '00000100-0000-4000-8000-000000000001';
const productId = '00000500-0000-4000-8000-000000000001';
const wh1 = '00000400-0000-4000-8000-000000000001';
const context: OrcaRlsContext = {
  actorScope: 'TENANT',
  tenantId,
  sellerUserId: '00000200-0000-4000-8000-000000000001',
  action: 'inventory.read',
};

describe('AllocationSuggestionService', () => {
  function setup(mode: 'SELECTED' | 'LEGACY' | 'INCONSISTENT' | 'NO_CONTRACT') {
    const scopeRow = {
      mode,
      warehouseIds: mode === 'SELECTED' ? [wh1] : null,
      warehouseAllowance: mode === 'SELECTED' ? 1 : 3,
    };
    const tx = {
      $queryRaw: jest.fn(async () => [scopeRow]),
      inventoryStock: { findMany: jest.fn(async () => []) },
      productLot: { findMany: jest.fn(async () => []) },
      inventoryNotificationSetting: { findMany: jest.fn(async () => []) },
      product: {
        findFirstOrThrow: jest.fn(async () => ({ minOutboundDays: 1 })),
      },
    };
    const db = {
      withOrcaContext: jest.fn(
        async (
          _ctx: OrcaRlsContext,
          work: (t: typeof tx) => Promise<unknown>,
        ) => work(tx),
      ),
    } as unknown as PrismaService;
    const velocityService = {
      regionalBaseline: jest.fn(() => ({ NORTH: 0.5, SOUTH: 0.5 })),
      computeInTransaction: jest.fn(async () => ({
        tenantId,
        productId,
        sku: 'SKU-1',
        productName: 'Product 1',
        windowStart: new Date('2026-09-19T00:00:00Z'),
        windowEnd: new Date('2026-10-19T00:00:00Z'),
        horizonDays: 30,
        totalVelocity: 0,
        total30DaySold: 0,
        hasSufficientHistory: false,
        modelVersion: 'FORMULA_30D',
        warehouses:
          mode === 'SELECTED'
            ? [
                {
                  warehouseId: wh1,
                  warehouseCode: 'HN',
                  warehouseName: 'Ha Noi',
                  region: 'NORTH',
                  total30DaySold: 0,
                  dailyVelocity: 0,
                  share: 1,
                  regionalShare: 1,
                  sampleSize: 0,
                },
              ]
            : [],
      })),
    } as unknown as SalesVelocityService;
    const clock: InventoryClock = {
      now: () => new Date('2026-10-19T05:00:00Z'),
    };
    return {
      tx,
      velocityService,
      service: new AllocationSuggestionService(velocityService, db, clock),
    };
  }

  it('filters velocity warehouses to selectedIds when mode is SELECTED', async () => {
    const { service, velocityService } = setup('SELECTED');
    const res = await service.getSuggestion(
      { tenantId, productId, totalQuantity: 100 },
      context,
    );
    expect(velocityService.computeInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      tenantId,
      productId,
      [wh1],
    );
    expect(res.allocations.map((a) => a.warehouseId)).toEqual([wh1]);
  });

  it('passes undefined allowedWarehouseIds for LEGACY contracts', async () => {
    const { service, velocityService } = setup('LEGACY');
    const res = await service.getSuggestion(
      { tenantId, productId, totalQuantity: 100 },
      context,
    );
    expect(velocityService.computeInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      tenantId,
      productId,
      undefined,
    );
    expect(res.warnings).toContain('NO_ELIGIBLE_WAREHOUSES');
  });

  it('fails closed for INCONSISTENT or NO_CONTRACT scope', async () => {
    await expect(
      setup('INCONSISTENT').service.getSuggestion(
        { tenantId, productId, totalQuantity: 100 },
        context,
      ),
    ).rejects.toMatchObject({
      code: 'INBOUND.ASN_WAREHOUSE_SELECTION_INVALID',
    });

    await expect(
      setup('NO_CONTRACT').service.getSuggestion(
        { tenantId, productId, totalQuantity: 100 },
        context,
      ),
    ).rejects.toMatchObject({
      code: 'INBOUND.ASN_WAREHOUSE_QUOTA_UNAVAILABLE',
    });
  });
});
