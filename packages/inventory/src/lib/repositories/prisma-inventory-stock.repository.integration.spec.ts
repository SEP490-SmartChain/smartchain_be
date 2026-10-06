import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaClient, TenantStatus, WarehouseStatus } from '@prisma/client';

import { type OrcaRlsContext, PrismaService } from '@smartchain/db';

import { PrismaInventoryStockRepository } from './prisma-inventory-stock.repository';

function requiredTestUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test')) {
    throw new Error(`${name} must point to a dedicated *_test database`);
  }
  return value;
}

const hasDbEnv = Boolean(
  process.env['INVENTORY_TEST_OWNER_URL'] &&
    process.env['INVENTORY_TEST_APP_URL'],
);

const describeIntegration = hasDbEnv ? describe : describe.skip;

describeIntegration(
  'PrismaInventoryStockRepository with real PostgreSQL',
  () => {
    let ownerDb: PrismaClient;
    let appDb: PrismaService;
    let repository: PrismaInventoryStockRepository;

    const tenantAId = randomUUID();
    const tenantBId = randomUUID();
    const tenantEmptyId = randomUUID();
    const tenantIds = [tenantAId, tenantBId, tenantEmptyId];

    const hanoiId = randomUUID();
    const saigonId = randomUUID();
    const danangInactiveId = randomUUID();
    const deletedWarehouseId = randomUUID();
    const betaWarehouseId = randomUUID();

    const teeId = randomUUID();
    const mugId = randomUUID();
    const inactiveProductId = randomUUID();
    const deletedProductId = randomUUID();
    const betaProductId = randomUUID();

    const teeHanoiId = randomUUID();
    const mugHanoiId = randomUUID();
    const teeSaigonId = randomUUID();
    const mugDanangId = randomUUID();
    const inactiveSaigonId = randomUUID();
    const deletedProductStockId = randomUUID();
    const deletedWarehouseStockId = randomUUID();
    const betaStockId = randomUUID();

    const visibleTenantAStockIds = [
      teeHanoiId,
      mugHanoiId,
      teeSaigonId,
      mugDanangId,
      inactiveSaigonId,
    ].sort();

    function warehouse(
      id: string,
      tenantId: string,
      code: string,
      overrides: { status?: WarehouseStatus; deletedAt?: Date } = {},
    ) {
      return {
        id,
        tenantId,
        ownershipScope: 'LEGACY_TENANT' as const,
        code,
        name: `${code} Warehouse`,
        address: '1 Test Street',
        provinceCode: '01',
        districtCode: '001',
        wardCode: '00001',
        latitude: 21.0,
        longitude: 105.8,
        dailyCapacity: 100,
        ...overrides,
      };
    }

    function product(
      id: string,
      tenantId: string,
      sku: string,
      name: string,
      overrides: { isActive?: boolean; deletedAt?: Date } = {},
    ) {
      return {
        id,
        tenantId,
        sku,
        name,
        weightG: 500,
        lengthCm: '10.00',
        widthCm: '5.00',
        heightCm: '3.00',
        declaredValue: '100000.00',
        ...overrides,
      };
    }

    function stock(
      id: string,
      tenantId: string,
      warehouseId: string,
      productId: string,
      onHandQty: number,
      reservedQty: number,
    ) {
      return {
        id,
        tenantId,
        warehouseId,
        productId,
        positionKind: 'LEGACY_UNMAPPED' as const,
        onHandQty,
        reservedQty,
      };
    }

    beforeAll(async () => {
      ownerDb = new PrismaClient({
        datasources: {
          db: { url: requiredTestUrl('INVENTORY_TEST_OWNER_URL') },
        },
      });
      appDb = new PrismaService({
        datasources: { db: { url: requiredTestUrl('INVENTORY_TEST_APP_URL') } },
      });
      repository = new PrismaInventoryStockRepository(appDb);

      await ownerDb.$transaction(async (tx) => {
        // Set RLS context for fixture creation
        await tx.$queryRaw`SELECT
          set_config('app.actor_scope', 'PLATFORM', true),
          set_config('app.platform_user', 'test-admin', true),
          set_config('app.seller_user', '', true),
          set_config('app.current_tenant', '', true),
          set_config('app.orca_action', 'seller_status.create', true)`;

        await tx.tenant.createMany({
          data: tenantIds.map((id, index) => ({
            id,
            name: `Inventory Tenant ${index}`,
            slug: `inventory-${id}`,
            status: TenantStatus.ACTIVE,
          })),
        });

        // Switch to TENANT scope for inventory resource creation (warehouses, products, stocks)
        // Create resources for tenant A
        await tx.$queryRaw`SELECT
          set_config('app.actor_scope', 'TENANT', true),
          set_config('app.seller_user', 'test-seller-a', true),
          set_config('app.platform_user', '', true),
          set_config('app.current_tenant', ${tenantAId}, true),
          set_config('app.warehouse', '', true),
          set_config('app.orca_action', 'inventory.create', true)`;

        await tx.warehouse.createMany({
          data: [
            warehouse(hanoiId, tenantAId, 'HN-01'),
            warehouse(saigonId, tenantAId, 'HCM-01'),
            warehouse(danangInactiveId, tenantAId, 'DN-01', {
              status: WarehouseStatus.INACTIVE,
            }),
            warehouse(deletedWarehouseId, tenantAId, 'OLD-01', {
              deletedAt: new Date('2026-09-01T00:00:00.000Z'),
            }),
          ],
        });

        // Create resources for tenant B
        await tx.$queryRaw`SELECT
          set_config('app.current_tenant', ${tenantBId}, true)`;

        await tx.warehouse.createMany({
          data: [warehouse(betaWarehouseId, tenantBId, 'BETA-01')],
        });

        // Reset to tenant A for products
        await tx.$queryRaw`SELECT
          set_config('app.current_tenant', ${tenantAId}, true)`;

        await tx.product.createMany({
          data: [
            product(teeId, tenantAId, 'ALPHA-TEE', 'Alpha Cotton Tee 100%'),
            product(mugId, tenantAId, 'ALPHA-MUG', 'Alpha Ceramic Mug'),
            product(
              inactiveProductId,
              tenantAId,
              'ALPHA-OLD',
              'Alpha Retired',
              {
                isActive: false,
              },
            ),
            product(
              deletedProductId,
              tenantAId,
              'ALPHA-GONE',
              'Alpha Deleted',
              {
                deletedAt: new Date('2026-09-01T00:00:00.000Z'),
              },
            ),
          ],
        });

        // Switch to tenant B for products
        await tx.$queryRaw`SELECT
          set_config('app.current_tenant', ${tenantBId}, true)`;

        await tx.product.createMany({
          data: [product(betaProductId, tenantBId, 'BETA-SKU', 'Beta Product')],
        });

        // Reset to tenant A for inventory stocks
        await tx.$queryRaw`SELECT
          set_config('app.current_tenant', ${tenantAId}, true)`;

        await tx.inventoryStock.createMany({
          data: [
            stock(teeHanoiId, tenantAId, hanoiId, teeId, 10, 2),
            stock(mugHanoiId, tenantAId, hanoiId, mugId, 5, 0),
            stock(teeSaigonId, tenantAId, saigonId, teeId, 7, 3),
            stock(mugDanangId, tenantAId, danangInactiveId, mugId, 20, 0),
            stock(
              inactiveSaigonId,
              tenantAId,
              saigonId,
              inactiveProductId,
              6,
              1,
            ),
            stock(
              deletedProductStockId,
              tenantAId,
              hanoiId,
              deletedProductId,
              9,
              0,
            ),
            stock(
              deletedWarehouseStockId,
              tenantAId,
              deletedWarehouseId,
              teeId,
              11,
              0,
            ),
          ],
        });

        // Switch to tenant B for inventory stocks
        await tx.$queryRaw`SELECT
          set_config('app.current_tenant', ${tenantBId}, true)`;

        await tx.inventoryStock.createMany({
          data: [
            stock(
              betaStockId,
              tenantBId,
              betaWarehouseId,
              betaProductId,
              50,
              0,
            ),
          ],
        });
      });
    });

    afterAll(async () => {
      if (ownerDb) {
        const where = { tenantId: { in: tenantIds } };
        await ownerDb.inventoryStock.deleteMany({ where });
        await ownerDb.product.deleteMany({ where });
        await ownerDb.warehouse.deleteMany({ where });
        await ownerDb.tenant.deleteMany({ where: { id: { in: tenantIds } } });
        await ownerDb.$disconnect();
      }
      if (appDb) {
        await appDb.$disconnect();
      }
    });

    const rlsCtx = (tenantId: string): OrcaRlsContext => ({
      actorScope: 'TENANT',
      sellerUserId: randomUUID(),
      tenantId,
      action: 'inventory.read',
    });

    describe('list', () => {
      it("returns only the requesting tenant's stock levels", async () => {
        const pageA = await repository.list(
          tenantAId,
          { limit: 20 },
          rlsCtx(tenantAId),
        );
        const pageB = await repository.list(
          tenantBId,
          { limit: 20 },
          rlsCtx(tenantBId),
        );

        expect(pageA.items.map((item) => item.id).sort()).toEqual(
          visibleTenantAStockIds,
        );
        expect(pageB.items.map((item) => item.id)).toEqual([betaStockId]);
      });

      it("returns an empty page when filtering by another tenant's warehouse", async () => {
        const page = await repository.list(
          tenantAId,
          {
            limit: 20,
            warehouseId: betaWarehouseId,
          },
          rlsCtx(tenantAId),
        );

        expect(page.items).toEqual([]);
        expect(page.pagination).toEqual({
          limit: 20,
          hasNext: false,
          nextCursor: null,
        });
      });

      it('excludes soft-deleted products and warehouses', async () => {
        const page = await repository.list(
          tenantAId,
          { limit: 20 },
          rlsCtx(tenantAId),
        );
        const ids = page.items.map((item) => item.id);

        expect(ids).not.toContain(deletedProductStockId);
        expect(ids).not.toContain(deletedWarehouseStockId);
      });

      it('maps quantities and joined product and warehouse fields', async () => {
        const page = await repository.list(
          tenantAId,
          {
            limit: 20,
            warehouseId: hanoiId,
            search: 'ALPHA-TEE',
          },
          rlsCtx(tenantAId),
        );

        expect(page.items).toHaveLength(1);
        expect(page.items[0]).toMatchObject({
          id: teeHanoiId,
          productId: teeId,
          sku: 'ALPHA-TEE',
          productName: 'Alpha Cotton Tee 100%',
          warehouseId: hanoiId,
          warehouseCode: 'HN-01',
          warehouseName: 'HN-01 Warehouse',
          onHandQty: 10,
          reservedQty: 2,
          availableQty: 8,
        });
        expect(page.items[0]?.lastSyncedAt).toBeInstanceOf(Date);
      });

      it('matches the search term against SKU case-insensitively', async () => {
        const page = await repository.list(
          tenantAId,
          {
            limit: 20,
            search: 'alpha-tee',
          },
          rlsCtx(tenantAId),
        );

        expect(page.items.map((item) => item.id).sort()).toEqual(
          [teeHanoiId, teeSaigonId].sort(),
        );
      });

      it('matches the search term against the product name case-insensitively', async () => {
        const page = await repository.list(
          tenantAId,
          {
            limit: 20,
            search: 'CERAMIC',
          },
          rlsCtx(tenantAId),
        );

        expect(page.items.map((item) => item.id).sort()).toEqual(
          [mugHanoiId, mugDanangId].sort(),
        );
      });

      it('returns only literal matches when the search term contains LIKE wildcards', async () => {
        const teeIds = [teeHanoiId, teeSaigonId].sort();
        const idsFor = async (search: string) =>
          (
            await repository.list(
              tenantAId,
              { limit: 20, search },
              rlsCtx(tenantAId),
            )
          ).items
            .map((item) => item.id)
            .sort();

        await expect(idsFor('100%')).resolves.toEqual(teeIds);
        await expect(idsFor('%')).resolves.toEqual(teeIds);
        await expect(idsFor('ALPHA_TEE')).resolves.toEqual([]);
        await expect(idsFor('\\')).resolves.toEqual([]);
      });

      it('filters by warehouse', async () => {
        const page = await repository.list(
          tenantAId,
          {
            limit: 20,
            warehouseId: hanoiId,
          },
          rlsCtx(tenantAId),
        );

        expect(page.items.map((item) => item.id).sort()).toEqual(
          [teeHanoiId, mugHanoiId].sort(),
        );
      });

      it('walks every page with the cursor without duplicates or gaps', async () => {
        const first = await repository.list(
          tenantAId,
          { limit: 2 },
          rlsCtx(tenantAId),
        );
        const second = await repository.list(
          tenantAId,
          {
            limit: 2,
            cursor: first.pagination.nextCursor ?? undefined,
          },
          rlsCtx(tenantAId),
        );
        const third = await repository.list(
          tenantAId,
          {
            limit: 2,
            cursor: second.pagination.nextCursor ?? undefined,
          },
          rlsCtx(tenantAId),
        );

        expect(first.pagination.hasNext).toBe(true);
        expect(second.pagination.hasNext).toBe(true);
        expect(third.pagination).toEqual({
          limit: 2,
          hasNext: false,
          nextCursor: null,
        });
        expect(
          [...first.items, ...second.items, ...third.items]
            .map((item) => item.id)
            .sort(),
        ).toEqual(visibleTenantAStockIds);
      });
    });

    describe('summarize', () => {
      it('counts active SKUs and sums available units of active SKUs in ACTIVE warehouses only', async () => {
        // 8 (TEE@HN) + 5 (MUG@HN) + 4 (TEE@HCM); loại MUG@DN (kho INACTIVE),
        // OLD@HCM (SKU ngừng bán), GONE (SKU xoá) và TEE@OLD (kho xoá).
        await expect(
          repository.summarize(tenantAId, rlsCtx(tenantAId)),
        ).resolves.toEqual({
          totalSkus: 2,
          availableUnits: 17,
        });
      });

      it("does not include another tenant's catalog or stock", async () => {
        await expect(
          repository.summarize(tenantBId, rlsCtx(tenantBId)),
        ).resolves.toEqual({
          totalSkus: 1,
          availableUnits: 50,
        });
      });

      it('returns zero available units when the tenant has no stock rows', async () => {
        await expect(
          repository.summarize(tenantEmptyId, rlsCtx(tenantEmptyId)),
        ).resolves.toEqual({
          totalSkus: 0,
          availableUnits: 0,
        });
      });
    });
  },
);
