import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type { PrismaService } from '@orca/db';
import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { ExpiryScanService } from './expiry-scan.service';
import { InventoryExpiryService } from './inventory-expiry.service';
import { InventoryNotificationSettingsService } from './inventory-notification-settings.service';
import { InventoryDigestDeliveryService } from './inventory-digest-delivery.service';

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
    throw new Error('Explicit loopback disposable test database required');
  return value;
}
(enabled ? describe : describe.skip)(
  'Sprint5 expiry on PostgreSQL with restricted worker and live actors',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      worker: PrismaService,
      principals: IntegrationPrincipals;
    const clock: InventoryClock = {
      now: () => new Date('2026-10-12T17:10:00Z'),
    };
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
    async function fixture(
      expiresOn = '2026-10-13',
      status: 'SELLABLE' | 'QUARANTINE' | 'RECALLED' = 'SELLABLE',
    ) {
      const tenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Synthetic expiry seller',
          slug: randomUUID(),
        },
      });
      const warehouse = await owner.warehouse.create({
        data: {
          id: randomUUID(),
          code: randomUUID(),
          name: 'Synthetic warehouse',
          address: 'Fixture',
          provinceCode: '01',
          wardCode: '001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 1000,
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
        },
      });
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId: warehouse.id,
          code: randomUUID(),
          zoneType: 'STORAGE',
          isActive: true,
        },
      });
      const bin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId: warehouse.id,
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
          name: 'Synthetic expiry SKU',
          weightG: 100,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValue: '1000',
          trackLot: true,
          trackExpiry: true,
          minOutboundDays: 30,
          nearExpiryDays: 45,
        },
      });
      const lot = await owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          productId: product.id,
          lotCode: randomUUID(),
          status,
          expiresOn: new Date(expiresOn),
          firstReceivedAt: clock.now(),
        },
      });
      const stock = await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          warehouseId: warehouse.id,
          productId: product.id,
          lotId: lot.id,
          binId: bin.id,
          unitWeightG: 100,
          unitVolumeM3: '0.001',
          onHandQty: 10,
          stockState: 'SELLABLE',
        },
      });
      await owner.role.upsert({
        where: { code: 'SELLER_OWNER' },
        create: {
          id: randomUUID(),
          code: 'SELLER_OWNER',
          name: 'SELLER_OWNER',
        },
        update: {},
      });
      const seller = await principals.sellerUser(tenant.id, 'SELLER_OWNER');
      return { tenant, warehouse, product, lot, stock, seller };
    }
    it('commits expiry and one alert/outbox on retries without changing physical quantity', async () => {
      const f = await fixture(),
        scan = new ExpiryScanService(worker, clock);
      await owner.inventoryNotificationSetting.create({
        data: {
          id: randomUUID(),
          tenantId: f.tenant.id,
          scopeKey: 'seller',
          channels: ['EMAIL'],
          emailRecipient: 'alerts@example.test',
        },
      });
      expect(await scan.scanLot(f.lot.id, f.tenant.id)).toBe(1);
      expect(await scan.scanLot(f.lot.id, f.tenant.id)).toBe(0);
      expect(
        await owner.productLot.findUnique({ where: { id: f.lot.id } }),
      ).toMatchObject({ status: 'EXPIRED' });
      expect(
        await owner.inventoryStock.findUnique({ where: { id: f.stock.id } }),
      ).toMatchObject({ onHandQty: 10, reservedQty: 0 });
      expect(
        await owner.inventoryAlert.count({ where: { tenantId: f.tenant.id } }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { tenantId: f.tenant.id, type: 'lot.near_expiry' },
        }),
      ).toBe(1);
      const digest = await owner.inventoryNotificationDigest.findFirstOrThrow({
        where: { tenantId: f.tenant.id, channel: 'EMAIL' },
      });
      expect(digest.payload).toMatchObject({
        businessDate: '2026-10-13',
        alerts: [{ lotId: f.lot.id, level: 'EXPIRED' }],
      });
      const delivery = new InventoryDigestDeliveryService(app),
        ownerRead = {
          actorScope: 'TENANT' as const,
          sellerUserId: f.seller,
          tenantId: f.tenant.id,
          action: 'stock_notification.read' as const,
        };
      const pending = await delivery.pending(ownerRead);
      expect(pending.items).toHaveLength(1);
      const claimRef = randomUUID(),
        updateContext = {
          ...ownerRead,
          action: 'stock_notification.update' as const,
        };
      expect(
        await delivery.claim(digest.id, { claimRef }, updateContext),
      ).toMatchObject({ status: 'CLAIMED', attempts: 1 });
      expect(
        await delivery.claim(digest.id, { claimRef }, updateContext),
      ).toMatchObject({ status: 'CLAIMED', attempts: 1 });
      expect(
        await delivery.outcome(
          digest.id,
          { claimRef, status: 'DELIVERED' },
          updateContext,
        ),
      ).toMatchObject({ status: 'DELIVERED' });
      expect(await delivery.pending(ownerRead)).toMatchObject({ items: [] });
    });
    it('retains saleable warning and never reopens quarantine or recall', async () => {
      const scan = new ExpiryScanService(worker, clock),
        saleable = await fixture('2026-11-12');
      await scan.scanLot(saleable.lot.id, saleable.tenant.id);
      expect(
        await owner.productLot.findUnique({ where: { id: saleable.lot.id } }),
      ).toMatchObject({ status: 'NEAR_EXPIRY' });
      for (const status of ['QUARANTINE', 'RECALLED'] as const) {
        const f = await fixture('2027-01-01', status);
        await scan.scanLot(f.lot.id, f.tenant.id);
        expect(
          await owner.productLot.findUnique({ where: { id: f.lot.id } }),
        ).toMatchObject({ status });
      }
    });
    it('honors a wider seller notification window without changing lot eligibility', async () => {
      const f = await fixture('2026-12-02'),
        scan = new ExpiryScanService(worker, clock);
      await owner.inventoryNotificationSetting.create({
        data: {
          id: randomUUID(),
          tenantId: f.tenant.id,
          warehouseId: f.warehouse.id,
          scopeKey: f.warehouse.id,
          warningDays: 60,
          channels: [],
        },
      });
      expect(await scan.scanLot(f.lot.id, f.tenant.id)).toBe(1);
      expect(
        await owner.productLot.findUnique({ where: { id: f.lot.id } }),
      ).toMatchObject({
        status: 'SELLABLE',
      });
      const outbox = await owner.outboxEvent.findFirstOrThrow({
        where: { tenantId: f.tenant.id, type: 'lot.near_expiry' },
      });
      expect(outbox.payload).toMatchObject({
        payload: { level: 'NEAR_EXPIRY' },
      });
      const page = await new InventoryExpiryService(app, clock).list(
        { limit: 50 },
        {
          actorScope: 'TENANT',
          sellerUserId: f.seller,
          tenantId: f.tenant.id,
          action: 'inventory.read',
        },
      );
      expect(page.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: f.stock.id, warningDays: 60 }),
        ]),
      );
    });
    it('rejects worker impersonation and unrelated stock edits while isolating seller reads', async () => {
      const f = await fixture(),
        foreign = await fixture();
      await expect(
        new ExpiryScanService(app, clock).scanLot(f.lot.id, f.tenant.id),
      ).rejects.toMatchObject({ code: expect.any(String) });
      await expect(
        worker.withSystemJobContext(
          'expiry_scan',
          'lot.update',
          (tx) =>
            tx.inventoryStock.update({
              where: { id: f.stock.id },
              data: { onHandQty: 99 },
            }),
          { jobId: f.lot.id, tenantId: f.tenant.id },
        ),
      ).rejects.toThrow(/42501|Expiry cannot edit physical stock/);
      expect(
        await owner.inventoryStock.findUnique({ where: { id: f.stock.id } }),
      ).toMatchObject({ onHandQty: 10 });
      const page = await new InventoryExpiryService(app, clock).list(
        { limit: 50 },
        {
          actorScope: 'TENANT',
          sellerUserId: f.seller,
          tenantId: f.tenant.id,
          action: 'inventory.read',
        },
      );
      expect(page.items.map((r) => r.id)).toContain(f.stock.id);
      expect(page.items.map((r) => r.id)).not.toContain(foreign.stock.id);
    });
    it('stores seller notification defaults with optimistic versioning under RLS', async () => {
      const f = await fixture(),
        settings = new InventoryNotificationSettingsService(app),
        sellerContext = {
          actorScope: 'TENANT' as const,
          sellerUserId: f.seller,
          tenantId: f.tenant.id,
          action: 'stock_notification.read' as const,
        };
      expect(await settings.get(sellerContext)).toMatchObject({
        tenantId: f.tenant.id,
        version: 0,
        bufferDays: 5,
      });
      const created = await settings.create(
        {
          tenantId: f.tenant.id,
          expectedVersion: 0,
          expiryEnabled: true,
          lowStockEnabled: true,
          warningDays: 45,
          transitDays: 2,
          bufferDays: 5,
          emailRecipient: 'alerts@example.test',
          channels: ['EMAIL'],
        },
        { ...sellerContext, action: 'stock_notification.create' },
      );
      expect(created).toMatchObject({ version: 1, channels: ['EMAIL'] });
      const updated = await settings.update(
        {
          tenantId: f.tenant.id,
          expectedVersion: 1,
          expiryEnabled: true,
          lowStockEnabled: false,
          warningDays: 60,
          transitDays: 2,
          bufferDays: 7,
          emailRecipient: 'alerts@example.test',
          channels: ['EMAIL'],
        },
        { ...sellerContext, action: 'stock_notification.update' },
      );
      expect(updated).toMatchObject({
        version: 2,
        lowStockEnabled: false,
        warningDays: 60,
      });
      await expect(
        settings.update(
          {
            tenantId: f.tenant.id,
            expectedVersion: 1,
            expiryEnabled: true,
            lowStockEnabled: false,
            warningDays: 60,
            transitDays: 2,
            bufferDays: 7,
            emailRecipient: 'alerts@example.test',
            channels: ['EMAIL'],
          },
          { ...sellerContext, action: 'stock_notification.update' },
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.STALE_NOTIFICATION_SETTING' });
    });
    it('requires a recipient before enabling a digest channel', async () => {
      const f = await fixture(),
        settings = new InventoryNotificationSettingsService(app);
      await expect(
        settings.create(
          {
            tenantId: f.tenant.id,
            expectedVersion: 0,
            expiryEnabled: true,
            lowStockEnabled: true,
            channels: ['EMAIL'],
          },
          {
            actorScope: 'TENANT',
            sellerUserId: f.seller,
            tenantId: f.tenant.id,
            action: 'stock_notification.create',
          },
        ),
      ).rejects.toMatchObject({
        code: 'INVENTORY.INVALID_NOTIFICATION_SETTING',
      });
    });
    it('hides notification recipients from staff and unrelated inventory actions after bootstrap', async () => {
      const f = await fixture();
      await owner.inventoryNotificationSetting.create({
        data: {
          id: randomUUID(),
          tenantId: f.tenant.id,
          scopeKey: 'seller',
          channels: ['EMAIL'],
          emailRecipient: 'synthetic-private@example.test',
        },
      });
      await new ExpiryScanService(worker, clock).scanLot(f.lot.id, f.tenant.id);
      const staff = await principals.sellerUser(f.tenant.id, 'SELLER_STAFF');

      for (const sellerUserId of [staff, f.seller]) {
        const result = await app.withOrcaContext(
          {
            actorScope: 'TENANT',
            sellerUserId,
            tenantId: f.tenant.id,
            action: 'inventory.read',
          },
          async (tx) => ({
            settings: await tx.inventoryNotificationSetting.findMany(),
            digests: await tx.inventoryNotificationDigest.findMany(),
          }),
        );

        expect(result).toEqual({ settings: [], digests: [] });
      }
    });
    it('claims once under concurrent callers and returns typed conflicts to losers', async () => {
      const f = await fixture();
      await owner.inventoryNotificationSetting.create({
        data: {
          id: randomUUID(),
          tenantId: f.tenant.id,
          scopeKey: 'seller',
          channels: ['EMAIL'],
          emailRecipient: 'alerts@example.test',
        },
      });
      await new ExpiryScanService(worker, clock).scanLot(f.lot.id, f.tenant.id);
      const digest = await owner.inventoryNotificationDigest.findFirstOrThrow({
        where: { tenantId: f.tenant.id },
      });
      const delivery = new InventoryDigestDeliveryService(app);
      const context = {
        actorScope: 'TENANT' as const,
        tenantId: f.tenant.id,
        sellerUserId: f.seller,
        action: 'stock_notification.update' as const,
      };

      const claims: ReturnType<typeof delivery.claim>[] = [];
      let resultsPromise = Promise.allSettled(claims);
      await owner.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM inventory_notification_digests WHERE id=${digest.id}::uuid FOR UPDATE`;
          claims.push(
            ...Array.from({ length: 10 }, () =>
              delivery.claim(digest.id, { claimRef: randomUUID() }, context),
            ),
          );
          resultsPromise = Promise.allSettled(claims);
          // Hold the row until competing sessions reach their lock. Without the
          // service lock, they all read PENDING then race to overwrite the claim.
          for (let attempt = 0; attempt < 500; attempt += 1) {
            const waiting = await owner.$queryRaw<{ count: bigint }[]>`
            SELECT count(*) AS count FROM pg_stat_activity
            WHERE pid<>pg_backend_pid() AND wait_event_type='Lock'
              AND query LIKE '%inventory_notification_digests%'`;
            if ((waiting[0]?.count ?? 0n) >= 2n) return;
          }
          throw new Error(
            'Concurrent digest sessions did not reach the row lock.',
          );
        },
        { timeout: 15000 },
      );
      const results = await resultsPromise;

      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected')
          expect(result.reason).toMatchObject({
            code: 'INVENTORY.DIGEST_ALREADY_CLAIMED',
          });
      }
      const row = await owner.inventoryNotificationDigest.findUniqueOrThrow({
        where: { id: digest.id },
      });
      expect(row).toMatchObject({ status: 'CLAIMED', attempts: 1 });
      const foreign = await fixture();
      await expect(
        delivery.claim(
          digest.id,
          { claimRef: randomUUID() },
          {
            ...context,
            tenantId: foreign.tenant.id,
            sellerUserId: foreign.seller,
          },
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.NOT_FOUND' });
      const claimRef = row.claimRef ?? '';
      await expect(
        delivery.outcome(
          digest.id,
          { claimRef: randomUUID(), status: 'DELIVERED' },
          context,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.DIGEST_CLAIM_MISMATCH' });
      const outcomes = await Promise.all(
        Array.from({ length: 5 }, () =>
          delivery.outcome(digest.id, { claimRef, status: 'UNKNOWN' }, context),
        ),
      );
      expect(outcomes.every((result) => result.status === 'UNKNOWN')).toBe(
        true,
      );
      expect(
        await owner.inventoryNotificationDigest.findUniqueOrThrow({
          where: { id: digest.id },
        }),
      ).toMatchObject({ status: 'UNKNOWN', attempts: 1 });
    });
  },
);
