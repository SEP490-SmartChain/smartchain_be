import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { AllocationSuggestionService } from './allocation-suggestion.service';
import { SalesVelocityService } from './sales-velocity.service';
import { LowStockScanService } from './low-stock-scan.service';
import { replenishmentSettings } from './replenishment-stock';
import { ExpiryScanService } from './expiry-scan.service';

const enabled = Boolean(
  process.env['INVENTORY_TEST_OWNER_URL'] &&
    process.env['INVENTORY_TEST_APP_URL'] &&
    process.env['INVENTORY_TEST_WORKER_URL'],
);
function connection(name: string): string {
  const value = process.env[name] ?? '',
    url = new URL(value);
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    !url.pathname.endsWith('_test')
  )
    throw new Error('Disposable loopback database required');
  return value;
}
(enabled ? describe : describe.skip)(
  'SS-1004 restricted PostgreSQL replenishment',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      worker: PrismaService,
      principals: IntegrationPrincipals;
    const clock: InventoryClock = {
      now: () => new Date('2026-10-19T05:00:00Z'),
    };
    const config = new ConfigService({ REPLENISHMENT_MIN_SAMPLES: 1 });
    beforeAll(() => {
      owner = new PrismaClient({
        datasources: { db: { url: connection('INVENTORY_TEST_OWNER_URL') } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: connection('INVENTORY_TEST_APP_URL') } },
      });
      worker = createInventoryIntegrationPrisma({
        datasources: { db: { url: connection('INVENTORY_TEST_WORKER_URL') } },
      });
      principals = new IntegrationPrincipals(owner);
    });
    afterAll(async () => {
      await Promise.all([
        owner?.$disconnect(),
        app?.$disconnect(),
        worker?.$disconnect(),
      ]);
    });
    async function fixture() {
      const tenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Synthetic replenishment',
          slug: randomUUID(),
        },
      });
      const wh = await owner.warehouse.create({
        data: {
          id: randomUUID(),
          code: randomUUID(),
          name: 'Synthetic North',
          address: 'Fixture',
          provinceCode: '01',
          wardCode: '001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 1000,
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          region: 'NORTH',
          // Historical-sales setup must also satisfy the database's live
          // allocation guard when this suite runs outside business hours.
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      const south = await owner.warehouse.create({
        data: {
          id: randomUUID(),
          code: randomUUID(),
          name: 'Synthetic South',
          address: 'Fixture',
          provinceCode: '79',
          wardCode: '001',
          latitude: 10,
          longitude: 106,
          dailyCapacity: 1000,
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          region: 'SOUTH',
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId: wh.id,
          code: randomUUID(),
          zoneType: 'STORAGE',
          isActive: true,
        },
      });
      const bin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId: wh.id,
          zoneId: zone.id,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: 1000000n,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
      const product = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          sku: randomUUID(),
          name: 'Synthetic SKU',
          weightG: 100,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValue: '1000',
          trackLot: true,
          trackExpiry: true,
          minOutboundDays: 1,
        },
      });
      const lot = await owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          productId: product.id,
          lotCode: randomUUID(),
          status: 'SELLABLE',
          expiresOn: new Date('2027-10-19'),
          firstReceivedAt: clock.now(),
        },
      });
      const stock = await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          warehouseId: wh.id,
          productId: product.id,
          lotId: lot.id,
          binId: bin.id,
          unitWeightG: 100,
          unitVolumeM3: '0.001',
          onHandQty: 139,
          stockState: 'SELLABLE',
        },
      });
      const seller = await principals.sellerUser(tenant.id, 'SELLER_OWNER');
      const staff = await principals.sellerUser(tenant.id, 'SELLER_STAFF');
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        const subPlanId = randomUUID();
        const planVerId = randomUUID();
        const contractId = randomUUID();
        await tx.subscriptionPlan.create({
          data: {
            id: subPlanId,
            code: `REP-${subPlanId}`,
            name: 'Replenishment Plan',
            orderQuota: 100,
            apiCallQuota: 0,
          },
        });
        await tx.servicePlanVersion.create({
          data: {
            id: planVerId,
            planId: subPlanId,
            versionNo: 1,
            monthlyFeeVnd: 0,
            salesOrderAllowance: 100,
            warehouseAllowance: 3,
            storageAllowanceM3: 10,
            includedServices: {},
            effectiveFrom: new Date('2026-01-01T00:00:00Z'),
            publishedByPlatformUserId: seller,
          },
        });
        await tx.sellerContract.create({
          data: {
            id: contractId,
            tenantId: tenant.id,
            contractKind: 'STANDARD',
            agreementVersionRef: 'replenishment-legacy',
            planVersionId: planVerId,
            serviceTariffVersionId: randomUUID(),
            freightTariffVersionId: randomUUID(),
            status: 'ACCEPTED',
            effectiveFrom: new Date('2026-01-01T00:00:00Z'),
            acceptedByUserId: seller,
            acceptedAt: new Date('2026-01-01T00:00:00Z'),
            depositRequiredVnd: 0,
            creditLimitVnd: 0,
            claimCapVnd: 0,
          },
        });
        await tx.tenant.update({
          where: { id: tenant.id },
          data: { currentContractId: contractId, serviceStatus: 'ACTIVE' },
        });
      });
      await owner.inventoryNotificationSetting.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          scopeKey: 'seller',
          transitDays: 2,
          bufferDays: 5,
          channels: ['EMAIL'],
          emailRecipient: 'fixture@example.test',
        },
      });
      const context: OrcaRlsContext = {
        actorScope: 'TENANT',
        tenantId: tenant.id,
        sellerUserId: seller,
        action: 'inventory.read',
      };
      return { tenant, wh, south, product, lot, stock, bin, staff, context };
    }
    async function sale(
      f: Awaited<ReturnType<typeof fixture>>,
      qty: number,
      kind: 'SALES' | 'WITHDRAWAL' = 'SALES',
      date = '2026-10-18T05:00:00Z',
    ) {
      const order = await owner.order.create({
        data: {
          id: randomUUID(),
          tenantId: f.tenant.id,
          externalOrderCode: randomUUID(),
          sourceChannel: 'TEST',
          recipientName: 'Synthetic',
          recipientPhone: '0000000000',
          recipientAddress: 'Fixture',
          toProvinceCode: '01',
          toWardCode: '001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER',
          customerShippingFee: 0,
          kind,
          requestedWarehouseId: kind === 'WITHDRAWAL' ? f.south.id : null,
        },
      });
      const fulfillment = await owner.fulfillmentOrder.create({
        data: {
          id: randomUUID(),
          tenantId: f.tenant.id,
          parentOrderId: order.id,
          warehouseId: f.south.id,
          sequenceNo: 1,
          codAmount: 0,
          chargeableWeightG: 100,
          handedOverAt: new Date(date),
        },
      });
      await owner.fulfillmentOrderItem.create({
        data: {
          id: randomUUID(),
          tenantId: f.tenant.id,
          fulfillmentOrderId: fulfillment.id,
          productId: f.product.id,
          qty,
          createdAt: new Date('2026-01-01T00:00:00Z'),
        },
      });
    }
    it('uses destination region and handover window, excludes withdrawals, and leaves GET read-only', async () => {
      const f = await fixture();
      await sale(f, 600);
      await sale(f, 300, 'WITHDRAWAL');
      await sale(f, 300, 'SALES', '2026-09-01T00:00:00Z');
      const velocity = new SalesVelocityService(app, clock, config);
      const summary = await velocity.computeProductVelocity(
        f.tenant.id,
        f.product.id,
        f.context,
      );
      expect(summary.total30DaySold).toBe(600);
      expect(
        summary.warehouses.find((w) => w.warehouseId === f.south.id)
          ?.dailyVelocity,
      ).toBe(0);
      const north = summary.warehouses.filter((w) => w.region === 'NORTH');
      expect(north.reduce((sum, w) => sum + w.dailyVelocity, 0)).toBe(20);
      const suggestion = await new AllocationSuggestionService(
        velocity,
        app,
        clock,
      ).getSuggestion(
        {
          tenantId: f.tenant.id,
          productId: f.product.id,
          totalQuantity: 400,
          declaredExpiryOn: '2026-10-29',
        },
        f.context,
      );
      expect(suggestion.allocations.length).toBeGreaterThan(0);
      expect(
        await owner.forecast.count({ where: { tenantId: f.tenant.id } }),
      ).toBe(0);
      const foreign = await fixture();
      await expect(
        velocity.computeProductVelocity(
          foreign.tenant.id,
          foreign.product.id,
          f.context,
        ),
      ).rejects.toThrow();
      const safe = await app.withOrcaContext(
        { ...f.context, sellerUserId: f.staff },
        (tx) => replenishmentSettings(tx, f.tenant.id),
      );
      expect(safe[0]).toEqual({
        scopeKey: 'seller',
        transitDays: 2,
        bufferDays: 5,
        lowStockEnabled: true,
      });
    });
    it('persists FORMULA_30D and emits one consolidated source-backed alert on concurrent retries', async () => {
      const f = await fixture();
      await sale(f, 600);
      // All active North warehouses share regional demand. Zero stock at peer warehouses is also low.
      await owner.productLot.update({
        where: { id: f.lot.id },
        data: { expiresOn: new Date('2026-10-19') },
      });
      await new ExpiryScanService(worker, clock).scanLot(f.lot.id, f.tenant.id);
      const scan = new LowStockScanService(
        worker,
        clock,
        new SalesVelocityService(worker, clock, config),
      );
      const results = await Promise.all([
        scan.sweepSellerLowStock(f.tenant.id),
        scan.sweepSellerLowStock(f.tenant.id),
      ]);
      expect(results.filter((r) => r.emitted)).toHaveLength(1);
      expect(
        await owner.forecast.count({
          where: { tenantId: f.tenant.id, modelVersion: 'FORMULA_30D' },
        }),
      ).toBeGreaterThan(0);
      expect(
        await owner.inventoryAlert.count({
          where: { tenantId: f.tenant.id, topic: 'stock.low' },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { tenantId: f.tenant.id, type: 'stock.low' },
        }),
      ).toBe(1);
      const digest = await owner.inventoryNotificationDigest.findFirstOrThrow({
        where: { tenantId: f.tenant.id },
      });
      expect(digest.payload).toMatchObject({
        businessDate: '2026-10-19',
        alerts: expect.arrayContaining([
          expect.objectContaining({
            totalItems: expect.any(Number),
            items: expect.any(Array),
          }),
        ]),
      });
      const discovered = await worker.withSystemJobContext(
        'replenishment_discovery',
        'inventory.read',
        (tx) =>
          tx.$queryRaw<
            { tenantId: string }[]
          >`SELECT * FROM orca_replenishment_sellers(NULL::uuid)`,
      );
      expect(discovered.some((r) => r.tenantId === f.tenant.id)).toBe(true);
      await expect(
        app.withSystemJobContext(
          'replenishment_scan',
          'inventory.read',
          (tx) =>
            tx.forecast.create({
              data: {
                id: randomUUID(),
                tenantId: f.tenant.id,
                productId: f.product.id,
                warehouseId: f.wh.id,
                windowStart: new Date('2026-09-19'),
                windowEnd: new Date('2026-10-19'),
                horizonDays: 30,
                sampleSize: 1,
                modelVersion: 'FORMULA_30D',
                forecastValues: {},
                evaluationBasis: {},
              },
            }),
          { tenantId: f.tenant.id },
        ),
      ).rejects.toThrow();
      const baselineCount = await owner.forecast.count({
        where: { tenantId: f.tenant.id },
      });
      const tomorrowClock: InventoryClock = {
        now: () => new Date('2026-10-20T05:00:00Z'),
      };
      const tomorrow = new LowStockScanService(
        worker,
        tomorrowClock,
        new SalesVelocityService(worker, tomorrowClock, config),
      );
      expect((await tomorrow.sweepSellerLowStock(f.tenant.id)).emitted).toBe(
        true,
      );
      expect(
        await owner.forecast.count({ where: { tenantId: f.tenant.id } }),
      ).toBe(baselineCount);
      await expect(
        worker.withSystemJobContext(
          'replenishment_scan',
          'inventory.read',
          (tx) =>
            tx.inventoryStock.update({
              where: { id: f.stock.id },
              data: { onHandQty: 1 },
            }),
          { tenantId: f.tenant.id },
        ),
      ).rejects.toThrow();
    });
    it('applies warehouse settings and excludes blocked stock', async () => {
      const f = await fixture();
      await sale(f, 600);
      await owner.inventoryNotificationSetting.create({
        data: {
          id: randomUUID(),
          tenantId: f.tenant.id,
          warehouseId: f.wh.id,
          scopeKey: f.wh.id,
          transitDays: 3,
          bufferDays: 5,
          lowStockEnabled: false,
        },
      });
      const scan = new LowStockScanService(
        app,
        clock,
        new SalesVelocityService(app, clock, config),
      );
      expect(
        (await scan.getRunningLowItems(f.tenant.id, f.context)).some(
          (i) => i.warehouseId === f.wh.id,
        ),
      ).toBe(false);
      await owner.inventoryNotificationSetting.update({
        where: {
          tenantId_scopeKey: { tenantId: f.tenant.id, scopeKey: f.wh.id },
        },
        data: { lowStockEnabled: true, bufferDays: 30 },
      });
      await owner.productLot.update({
        where: { id: f.lot.id },
        data: { status: 'QUARANTINE' },
      });
      const item = (await scan.getRunningLowItems(f.tenant.id, f.context)).find(
        (i) => i.warehouseId === f.wh.id,
      );
      expect(item).toMatchObject({
        availableStock: 0,
        daysOfStockLeft: 0,
        transitDays: 3,
        bufferDays: 30,
      });
    });

    it('filters allocation suggestion input warehouses to configured seller selection before computing shares', async () => {
      const f = await fixture();
      await sale(f, 600);
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.sellerContract.updateMany({
          where: { tenantId: f.tenant.id },
          data: {
            asnWarehouseSelection: {
              version: 1,
              warehouseIds: [f.wh.id],
            },
          },
        });
      });
      const suggestion = await new AllocationSuggestionService(
        new SalesVelocityService(app, clock, config),
        app,
        clock,
      ).getSuggestion(
        {
          tenantId: f.tenant.id,
          productId: f.product.id,
          totalQuantity: 400,
          declaredExpiryOn: '2026-10-29',
        },
        f.context,
      );
      expect(suggestion.allocations.map((a) => a.warehouseId)).toEqual([
        f.wh.id,
      ]);
    });
  },
);
