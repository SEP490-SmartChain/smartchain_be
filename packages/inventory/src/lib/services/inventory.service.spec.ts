import type { OrcaRlsContext } from '@smartchain/db';
import type {
  InventoryStockLevel,
  InventoryStockPage,
  InventoryStockSummary,
} from '../domain/inventory-stock.types';
import { InventoryStockRepository } from '../repositories/inventory-stock.repository';
import { InventoryService } from './inventory.service';

const tenantId = '00000000-0000-4000-8000-000000000002';
const mockContext: OrcaRlsContext = {
  actorScope: 'TENANT',
  sellerUserId: '00000000-0000-4000-8000-000000000001',
  tenantId,
  action: 'inventory.read',
};

const stockLevel: InventoryStockLevel = {
  id: '00000000-0000-4000-8000-000000000020',
  productId: '00000000-0000-4000-8000-000000000010',
  sku: 'SKU-001',
  productName: 'Sample Product',
  warehouseId: '00000000-0000-4000-8000-000000000030',
  warehouseCode: 'HN-01',
  warehouseName: 'Ha Noi Hub',
  onHandQty: 10,
  reservedQty: 2,
  availableQty: 8,
  lastSyncedAt: new Date('2026-09-20T02:00:00.000Z'),
};

function harness() {
  const repository: jest.Mocked<InventoryStockRepository> = {
    list: jest.fn(),
    summarize: jest.fn(),
  };
  return { repository, service: new InventoryService(repository) };
}

describe('InventoryService.listStockLevels', () => {
  it('returns the repository page scoped to the given tenant and filters', async () => {
    const h = harness();
    const page: InventoryStockPage = {
      items: [stockLevel],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    };
    h.repository.list.mockResolvedValue(page);
    const filter = {
      limit: 20,
      search: 'sku',
      warehouseId: stockLevel.warehouseId,
    };

    await expect(
      h.service.listStockLevels(tenantId, filter, mockContext),
    ).resolves.toEqual(page);

    expect(h.repository.list).toHaveBeenCalledWith(
      tenantId,
      filter,
      mockContext,
    );
  });
});

describe('InventoryService.getStockSummary', () => {
  it('returns the repository summary for the given tenant', async () => {
    const h = harness();
    const summary: InventoryStockSummary = { totalSkus: 2, availableUnits: 22 };
    h.repository.summarize.mockResolvedValue(summary);

    await expect(
      h.service.getStockSummary(tenantId, mockContext),
    ).resolves.toEqual(summary);

    expect(h.repository.summarize).toHaveBeenCalledWith(tenantId, mockContext);
  });
});
