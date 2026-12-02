import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { EvidenceStorage, type EvidenceObject } from '@orca/shared';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { InventoryClock } from '../adapters/inventory-clock';
import { PrismaInventoryFacade } from './prisma-inventory-facade';
import { InventoryRestorationService } from './inventory-restoration.service';
import { InventoryWorkflowService } from './inventory-workflow.service';
const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  !!process.env['BILLING_TEST_APP_URL'];
class PrivateEvidence extends EvidenceStorage {
  readonly verified = new Set<string>();
  async signUpload(input: EvidenceObject) {
    this.verified.add(input.objectKey);
    return {
      method: 'PUT' as const,
      uploadUrl: 'https://private.example.test/upload',
      expiresInSeconds: 60,
      headers: {},
    };
  }
  async verify(input: EvidenceObject) {
    if (!this.verified.has(input.objectKey))
      throw new Error('Missing uploaded bytes');
  }
  async signDownload() {
    return {
      downloadUrl: 'https://private.example.test/download',
      expiresInSeconds: 60,
    };
  }
}
(enabled ? describe : describe.skip)(
  'Sprint5 inventory workflows with actual restricted PostgreSQL',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      service: InventoryWorkflowService,
      principals: IntegrationPrincipals,
      storage: PrivateEvidence;
    let tenantId: string,
      warehouseId: string,
      staffId: string,
      managerId: string,
      sellerId: string;
    const evidence = {
      contentType: 'image/png' as const,
      fileSizeBytes: 32,
      sha256: 'a'.repeat(64),
    };
    function platform(
      action: OrcaRlsContext['action'],
      manager = false,
    ): Extract<OrcaRlsContext, { actorScope: 'PLATFORM' }> {
      return {
        actorScope: 'PLATFORM',
        platformUserId: manager ? managerId : staffId,
        warehouseId,
        action,
      };
    }
    function seller(action: OrcaRlsContext['action']): OrcaRlsContext {
      return {
        actorScope: 'TENANT',
        sellerUserId: sellerId,
        tenantId,
        warehouseId,
        action,
      };
    }
    beforeAll(async () => {
      for (const key of ['BILLING_TEST_APP_URL', 'BILLING_TEST_OWNER_URL']) {
        const u = new URL(process.env[key] ?? '');
        if (u.hostname !== '127.0.0.1' || !u.pathname.endsWith('_test'))
          throw new Error('Disposable database required.');
      }
      owner = new PrismaClient({
        datasources: { db: { url: process.env['BILLING_TEST_OWNER_URL'] } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: process.env['BILLING_TEST_APP_URL'] } },
      });
      principals = new IntegrationPrincipals(owner);
      const tenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Synthetic Sprint5',
          slug: randomUUID(),
        },
      });
      tenantId = tenant.id;
      const wh = await owner.warehouse.create({
        data: {
          id: randomUUID(),
          code: randomUUID(),
          name: 'Synthetic restoration',
          address: 'Synthetic address',
          provinceCode: '01',
          wardCode: '00001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 1000,
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      warehouseId = wh.id;
      staffId = await principals.platformUser('WAREHOUSE_STAFF');
      managerId = await principals.platformUser('WAREHOUSE_MANAGER');
      sellerId = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      await principals.assignWarehouse(staffId, warehouseId);
      await principals.assignWarehouse(managerId, warehouseId);
      storage = new PrivateEvidence();
      const clock = new InventoryClock();
      service = new InventoryWorkflowService(
        app,
        new PrismaInventoryFacade(app, clock),
        new InventoryRestorationService(app, clock),
        storage,
      );
    });
    afterAll(async () => {
      await app?.$disconnect();
      await owner?.$disconnect();
    });
    async function fixture() {
      const product = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId,
          sku: randomUUID(),
          name: 'Synthetic product',
          weightG: 100,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValue: '1000',
          trackExpiry: false,
        },
      });
      const lot = await owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId,
          productId: product.id,
          lotCode: randomUUID(),
          status: 'SELLABLE',
          firstReceivedAt: new Date(),
        },
      });
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId,
          code: randomUUID(),
          zoneType: 'STORAGE',
          isActive: true,
        },
      });
      const bin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId,
          zoneId: zone.id,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: 1000000n,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
      const stock = await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          productId: product.id,
          lotId: lot.id,
          binId: bin.id,
          stockState: 'SELLABLE',
          onHandQty: 10,
          unitWeightG: 100,
          unitVolumeM3: '0.001',
        },
      });
      return { product, lot, bin, stock };
    }
    async function count() {
      const f = await fixture();
      const c = await owner.cycleCount.create({
        data: {
          id: randomUUID(),
          warehouseId,
          status: 'PLANNED',
          snapshotAt: new Date(),
          movementCutoffRef: `pick-short:${randomUUID()}`,
          assignedToPlatformUserId: staffId,
        },
      });
      const l = await owner.cycleCountLine.create({
        data: {
          id: randomUUID(),
          cycleCountId: c.id,
          warehouseId,
          tenantId,
          stockId: f.stock.id,
          expectedQty: 10,
          reviewStatus: 'PENDING',
        },
      });
      return { ...f, c, l };
    }
    function scans(f: Awaited<ReturnType<typeof fixture>>) {
      return {
        binScan: f.bin.code,
        skuScan: f.product.sku,
        lotScan: f.lot.lotCode,
      };
    }
    it('projects blind Staff counts while Manager receives the snapshot; rejects foreign warehouse and Owner', async () => {
      const f = await count();
      const staff = await service.counts(platform('count_internal.read'));
      const manager = await service.counts(
        platform('count_internal.read', true),
      );
      expect(
        staff.items.find((r) => r.id === f.c.id)?.lines[0],
      ).not.toHaveProperty('expectedQty');
      expect(
        manager.items.find((r) => r.id === f.c.id)?.lines[0],
      ).toHaveProperty('expectedQty', 10);
      await expect(
        service.counts({
          ...platform('count_internal.read'),
          warehouseId: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      await expect(
        service.counts(seller('count_internal.read')),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
    });
    it('requires uploaded evidence, Manager review, stable retries and posts one count adjustment', async () => {
      const f = await count();
      const input = {
        operationId: randomUUID(),
        expectedVersion: 1,
        lineId: f.l.id,
        observedQty: 8,
        evidence,
        ...scans(f),
      };
      await expect(
        service.observe(f.c.id, input, platform('count_internal.update')),
      ).rejects.toThrow('Missing uploaded bytes');
      await service.countEvidence(
        f.c.id,
        f.l.id,
        evidence,
        platform('count_internal.update'),
      );
      const observed = await service.observe(
        f.c.id,
        input,
        platform('count_internal.update'),
      );
      expect(observed.status).toBe('REVIEW');
      expect(
        await service.observe(f.c.id, input, platform('count_internal.update')),
      ).toEqual(observed);
      await expect(
        service.postCount(
          f.c.id,
          { operationId: randomUUID(), expectedVersion: 2 },
          platform('count_adjustment.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.APPROVAL_REQUIRED' });
      await service.reviewCount(
        f.c.id,
        {
          operationId: randomUUID(),
          expectedVersion: 2,
          decision: 'APPROVE',
          reason: 'Verified physical count',
        },
        platform('count_internal.update', true),
      );
      // UC-59: Staff never post a count adjustment, even after Manager approval.
      await expect(
        service.postCount(
          f.c.id,
          { operationId: randomUUID(), expectedVersion: 3 },
          platform('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      const post = { operationId: randomUUID(), expectedVersion: 3 };
      expect(
        (
          await service.postCount(
            f.c.id,
            post,
            platform('count_adjustment.create', true),
          )
        ).status,
      ).toBe('POSTED');
      await service.postCount(
        f.c.id,
        post,
        platform('count_adjustment.create', true),
      );
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(8);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.l.id, type: 'COUNT_ADJUST' },
        }),
      ).toBe(1);
      // Posting releases the stock claim so a later plan can count the same position again.
      expect(
        await owner.cycleCountStockClaim.count({
          where: { cycleCountId: f.c.id },
        }),
      ).toBe(0);
    });
    it('rejects Staff signing its own approval at the database boundary', async () => {
      const f = await count();
      await expect(
        app.withOrcaContext(platform('count_internal.update'), (tx) =>
          tx.cycleCount.update({
            where: { id: f.c.id },
            data: {
              status: 'APPROVED',
              approvedByPlatformUserId: staffId,
              version: { increment: 1 },
            },
          }),
        ),
      ).rejects.toThrow();
    });
    it('archives rejected observations and takes a new blind snapshot', async () => {
      const f = await count();
      await service.countEvidence(
        f.c.id,
        f.l.id,
        evidence,
        platform('count_internal.update'),
      );
      await service.observe(
        f.c.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          lineId: f.l.id,
          observedQty: 7,
          evidence,
          ...scans(f),
        },
        platform('count_internal.update'),
      );
      await service.reviewCount(
        f.c.id,
        {
          operationId: randomUUID(),
          expectedVersion: 2,
          decision: 'REJECT',
          reason: 'Recount required',
        },
        platform('count_internal.update', true),
      );
      const reset = await service.resnapshot(
        f.c.id,
        {
          operationId: randomUUID(),
          expectedVersion: 3,
          decision: 'REJECT',
          reason: 'Verified new snapshot',
        },
        platform('count_internal.update', true),
      );
      expect(reset.previous[0]?.observedQty).toBe(7);
      expect(
        (
          await owner.cycleCountLine.findUniqueOrThrow({
            where: { id: f.l.id },
          })
        ).observedQty,
      ).toBeNull();
    });
    async function planFixture(
      binCode = randomUUID(),
      binCapacity = { maxWeightG: 1000000n, maxVolumeM3: '10', onHandQty: 12 },
    ) {
      const tenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: `Synthetic ${binCode}`,
          slug: randomUUID(),
        },
      });
      const product = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          sku: randomUUID(),
          name: 'Synthetic counted product',
          weightG: 100,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValue: '1000',
          trackExpiry: false,
        },
      });
      const lot = await owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          productId: product.id,
          lotCode: randomUUID(),
          status: 'SELLABLE',
          firstReceivedAt: new Date(),
        },
      });
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId,
          code: randomUUID(),
          zoneType: 'STORAGE',
          isActive: true,
        },
      });
      const bin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId,
          zoneId: zone.id,
          code: binCode,
          barcode: randomUUID(),
          maxWeightG: binCapacity.maxWeightG,
          maxVolumeM3: binCapacity.maxVolumeM3,
          isActive: true,
        },
      });
      const stock = await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          warehouseId,
          productId: product.id,
          lotId: lot.id,
          binId: bin.id,
          stockState: 'SELLABLE',
          onHandQty: binCapacity.onHandQty,
          unitWeightG: 100,
          unitVolumeM3: '0.001',
        },
      });
      return { tenant, product, lot, bin, stock };
    }
    it('creates one Manager plan over two sellers with a server-derived snapshot and platform journal', async () => {
      const first = await planFixture();
      const second = await planFixture();
      const input = {
        operationId: randomUUID(),
        binIds: [first.bin.id, second.bin.id],
        assigneeId: staffId,
        reason: 'Scheduled periodic count',
      };
      const plan = await service.createCount(
        input,
        platform('count_internal.create', true),
      );
      expect(plan.status).toBe('PLANNED');
      expect(plan.lineCount).toBe(2);
      const lines = await owner.cycleCountLine.findMany({
        where: { cycleCountId: plan.id },
        orderBy: { tenantId: 'asc' },
      });
      expect(lines.map((l) => l.expectedQty)).toEqual([12, 12]);
      expect(new Set(lines.map((l) => l.tenantId))).toEqual(
        new Set([first.tenant.id, second.tenant.id]),
      );
      // Replay returns the committed plan; a changed intent conflicts.
      expect(
        await service.createCount(
          input,
          platform('count_internal.create', true),
        ),
      ).toEqual(plan);
      await expect(
        service.createCount(
          { ...input, reason: 'A different periodic count' },
          platform('count_internal.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.IDEMPOTENCY_CONFLICT' });
      // The command journal is warehouse-owned, not bound to either seller.
      const journal = await owner.cycleCountOperation.findFirstOrThrow({
        where: { cycleCountId: plan.id, kind: 'CREATE' },
      });
      expect(journal.warehouseId).toBe(warehouseId);
      expect(journal.actorPlatformUserId).toBe(managerId);
      // Staff and Owner cannot open a plan.
      await expect(
        service.createCount(
          { ...input, operationId: randomUUID() },
          platform('count_internal.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      await expect(
        service.createCount(
          { ...input, operationId: randomUUID(), assigneeId: staffId },
          {
            actorScope: 'TENANT',
            sellerUserId: sellerId,
            tenantId,
            warehouseId,
            action: 'count_internal.create',
          },
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
    });
    it('refuses an assignee outside the counted warehouse and an empty filter result', async () => {
      const other = await owner.warehouse.create({
        data: {
          id: randomUUID(),
          code: randomUUID(),
          name: 'Foreign warehouse',
          address: 'Synthetic address',
          provinceCode: '01',
          wardCode: '00001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 10,
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      const foreignStaff = await principals.platformUser('WAREHOUSE_STAFF');
      await principals.assignWarehouse(foreignStaff, other.id);
      const first = await planFixture();
      await expect(
        service.createCount(
          {
            operationId: randomUUID(),
            binIds: [first.bin.id],
            assigneeId: foreignStaff,
            reason: 'Cross-warehouse assignment attempt',
          },
          platform('count_internal.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_SOURCE' });
      await expect(
        service.createCount(
          {
            operationId: randomUUID(),
            skuCodes: [`no-such-sku-${randomUUID()}`],
            assigneeId: staffId,
            reason: 'Empty selection attempt',
          },
          platform('count_internal.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_SOURCE' });
    });
    it('blocks overlapping active counts, including a PICK_SHORT spot count on the same position', async () => {
      const first = await planFixture();
      const plan = await service.createCount(
        {
          operationId: randomUUID(),
          binIds: [first.bin.id],
          assigneeId: staffId,
          reason: 'First scheduled count',
        },
        platform('count_internal.create', true),
      );
      await expect(
        service.createCount(
          {
            operationId: randomUUID(),
            binIds: [first.bin.id],
            assigneeId: staffId,
            reason: 'Overlapping second count',
          },
          platform('count_internal.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.COUNT_OVERLAP' });
      // A PICK_SHORT spot count cannot claim the same position while the plan is active.
      await expect(
        app.withOrcaContext(platform('inventory.update'), async (tx) => {
          const spot = randomUUID();
          await tx.cycleCount.create({
            data: {
              id: spot,
              warehouseId,
              status: 'PLANNED',
              snapshotAt: new Date(),
              movementCutoffRef: `pick-short:${randomUUID()}`,
              assignedToPlatformUserId: staffId,
            },
          });
          await tx.cycleCountLine.create({
            data: {
              id: randomUUID(),
              cycleCountId: spot,
              tenantId: first.tenant.id,
              warehouseId,
              stockId: first.stock.id,
              expectedQty: 12,
              reviewStatus: 'PENDING',
            },
          });
        }),
      ).rejects.toThrow();
      // The active plan holds exactly one claim on the position.
      await expect(
        owner.cycleCountStockClaim.count({ where: { cycleCountId: plan.id } }),
      ).resolves.toBe(1);
    });
    it('rejects a scan that does not match the line and keeps zero as a valid blind count', async () => {
      const f = await count();
      await service.countEvidence(
        f.c.id,
        f.l.id,
        evidence,
        platform('count_internal.update'),
      );
      await expect(
        service.observe(
          f.c.id,
          {
            operationId: randomUUID(),
            expectedVersion: 1,
            lineId: f.l.id,
            observedQty: 4,
            evidence,
            binScan: f.bin.code,
            skuScan: 'WRONG-SKU',
            lotScan: f.lot.lotCode,
          },
          platform('count_internal.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.SCAN_MISMATCH' });
      await expect(
        service.observe(
          f.c.id,
          {
            operationId: randomUUID(),
            expectedVersion: 1,
            lineId: f.l.id,
            observedQty: 4,
            evidence,
            binScan: 'WRONG-BIN',
            skuScan: f.product.sku,
            lotScan: f.lot.lotCode,
          },
          platform('count_internal.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.SCAN_MISMATCH' });
      expect(
        (
          await owner.cycleCountLine.findUniqueOrThrow({
            where: { id: f.l.id },
          })
        ).observedQty,
      ).toBeNull();
      const zero = await service.observe(
        f.c.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          lineId: f.l.id,
          observedQty: 0,
          evidence,
          ...scans(f),
        },
        platform('count_internal.update'),
      );
      expect(zero.status).toBe('REVIEW');
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(10);
    });
    it('rolls the whole plan back when one line fails and never half-posts', async () => {
      const first = await planFixture();
      const second = await planFixture();
      const plan = await service.createCount(
        {
          operationId: randomUUID(),
          binIds: [first.bin.id, second.bin.id],
          assigneeId: staffId,
          reason: 'Two-line count for rollback',
        },
        platform('count_internal.create', true),
      );
      const lines = await owner.cycleCountLine.findMany({
        where: { cycleCountId: plan.id },
        orderBy: { id: 'asc' },
      });
      let version = 1;
      for (const line of lines) {
        const stock = await owner.inventoryStock.findUniqueOrThrow({
          where: { id: line.stockId },
          include: {
            product: { select: { sku: true } },
            orcaBin: { select: { code: true } },
            orcaLot: { select: { lotCode: true } },
          },
        });
        await service.countEvidence(
          plan.id,
          line.id,
          evidence,
          platform('count_internal.update'),
        );
        await service.observe(
          plan.id,
          {
            operationId: randomUUID(),
            expectedVersion: version,
            lineId: line.id,
            observedQty: 9,
            evidence,
            binScan: stock.orcaBin?.code ?? '',
            skuScan: stock.product.sku,
            lotScan: stock.orcaLot?.lotCode ?? '',
          },
          platform('count_internal.update'),
        );
        version += 1;
      }
      await service.reviewCount(
        plan.id,
        {
          operationId: randomUUID(),
          expectedVersion: version,
          decision: 'APPROVE',
          reason: 'Reviewed both lines',
        },
        platform('count_internal.update', true),
      );
      version += 1;
      // Stock moved after the snapshot on the second line only.
      const movedStock = await owner.inventoryStock.findUniqueOrThrow({
        where: { id: lines[1]!.stockId },
      });
      await owner.inventoryTransaction.create({
        data: {
          id: randomUUID(),
          tenantId: lines[1]!.tenantId,
          warehouseId,
          stockId: lines[1]!.stockId,
          productId: movedStock.productId,
          type: 'PICK',
          onHandDelta: -1,
          reservedDelta: 0,
          onHandAfter: movedStock.onHandQty,
          reservedAfter: movedStock.reservedQty,
          refType: 'rollback-test',
          refId: randomUUID(),
        },
      });
      await expect(
        service.postCount(
          plan.id,
          { operationId: randomUUID(), expectedVersion: version },
          platform('count_adjustment.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.STALE_COUNT' });
      expect(
        await owner.inventoryTransaction.count({
          where: {
            type: 'COUNT_ADJUST',
            refType: 'cycle_count_line',
            refId: { in: lines.map((l) => l.id) },
          },
        }),
      ).toBe(0);
      const header = await owner.cycleCount.findUniqueOrThrow({
        where: { id: plan.id },
      });
      expect(header.status).toBe('APPROVED');
      for (const line of lines)
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: line.stockId },
            })
          ).onHandQty,
        ).toBe(12);
    });
    // ---------- CR-06: real concurrency / boundary / revocation scenarios ----------
    /** Drives one plan to a fully observed, Manager-approved state. */
    async function approvedPlan(
      fixturePromise: ReturnType<typeof planFixture>,
      override?: { observedQty?: number },
    ) {
      const f = await fixturePromise;
      const plan = await service.createCount(
        {
          operationId: randomUUID(),
          binIds: [f.bin.id],
          assigneeId: staffId,
          reason: 'Approved plan fixture',
        },
        platform('count_internal.create', true),
      );
      const lines = await owner.cycleCountLine.findMany({
        where: { cycleCountId: plan.id },
        orderBy: { id: 'asc' },
      });
      let version = 1;
      for (const line of lines) {
        await service.countEvidence(
          plan.id,
          line.id,
          evidence,
          platform('count_internal.update'),
        );
        await service.observe(
          plan.id,
          {
            operationId: randomUUID(),
            expectedVersion: version,
            lineId: line.id,
            observedQty: override?.observedQty ?? 9,
            evidence,
            binScan: f.bin.code,
            skuScan: f.product.sku,
            lotScan: f.lot.lotCode,
          },
          platform('count_internal.update'),
        );
        version += 1;
      }
      await service.reviewCount(
        plan.id,
        {
          operationId: randomUUID(),
          expectedVersion: version,
          decision: 'APPROVE',
          reason: 'Reviewed physical count',
        },
        platform('count_internal.update', true),
      );
      version += 1;
      return { ...f, plan, lines, version };
    }

    it('C05 race: two Managers creating a plan on the same stock yield one active claim', async () => {
      const f = await planFixture();
      const input = () => ({
        operationId: randomUUID(),
        binIds: [f.bin.id],
        assigneeId: staffId,
        reason: 'Concurrent overlap attempt',
      });
      const results = await Promise.allSettled([
        service.createCount(input(), platform('count_internal.create', true)),
        service.createCount(input(), platform('count_internal.create', true)),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
        code: 'INVENTORY.COUNT_OVERLAP',
      });
      expect(
        await owner.cycleCountStockClaim.count({
          where: { stockId: f.stock.id },
        }),
      ).toBe(1);
      const active = await owner.cycleCount.findMany({
        where: { warehouseId, status: { not: 'POSTED' } },
        select: { id: true },
      });
      expect(
        await owner.cycleCountLine.count({
          where: {
            stockId: f.stock.id,
            cycleCountId: { in: active.map((row) => row.id) },
          },
        }),
      ).toBe(1);
    });

    it('C16 race: two concurrent posts produce exactly one COUNT_ADJUST per line', async () => {
      const approved = await approvedPlan(planFixture());
      const first = service.postCount(
        approved.plan.id,
        { operationId: randomUUID(), expectedVersion: approved.version },
        platform('count_adjustment.create', true),
      );
      const second = service.postCount(
        approved.plan.id,
        { operationId: randomUUID(), expectedVersion: approved.version },
        platform('count_adjustment.create', true),
      );
      const results = await Promise.allSettled([first, second]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      expect(fulfilled).toHaveLength(1);
      expect(
        (results.find((r) => r.status === 'rejected') as PromiseRejectedResult)
          .reason,
      ).toMatchObject({ code: expect.stringMatching(/^INVENTORY\./) });
      for (const line of approved.lines)
        expect(
          await owner.inventoryTransaction.count({
            where: { refId: line.id, type: 'COUNT_ADJUST' },
          }),
        ).toBe(1);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: approved.stock.id },
          })
        ).onHandQty,
      ).toBe(9);
      // A lost response can be replayed with the same reference only.
      expect(
        await owner.cycleCountStockClaim.count({
          where: { stockId: approved.stock.id },
        }),
      ).toBe(0);
    });

    it('C14 boundary: observed below reserved and over bin capacity both roll back', async () => {
      // Reserved boundary: 9 units reserved, observed 5 -> the stock can never fall below holds.
      const reserved = await approvedPlan(planFixture(), { observedQty: 5 });
      await owner.inventoryStock.update({
        where: { id: reserved.stock.id },
        data: { reservedQty: 9 },
      });
      await expect(
        service.postCount(
          reserved.plan.id,
          { operationId: randomUUID(), expectedVersion: reserved.version },
          platform('count_adjustment.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.STALE_COUNT' });
      expect(
        await owner.inventoryTransaction.count({
          where: {
            refId: { in: reserved.lines.map((l) => l.id) },
            type: 'COUNT_ADJUST',
          },
        }),
      ).toBe(0);
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: reserved.plan.id },
          })
        ).status,
      ).toBe('APPROVED');

      // Capacity boundary: bin accepts 15 units of 100 g, the observed 20 would exceed it.
      const capacity = await approvedPlan(
        planFixture(randomUUID(), {
          maxWeightG: 1500n,
          maxVolumeM3: '10',
          onHandQty: 12,
        }),
        { observedQty: 20 },
      );
      await expect(
        service.postCount(
          capacity.plan.id,
          { operationId: randomUUID(), expectedVersion: capacity.version },
          platform('count_adjustment.create', true),
        ),
      ).rejects.toThrow(/capacity/i);
      expect(
        await owner.inventoryTransaction.count({
          where: {
            refId: { in: capacity.lines.map((l) => l.id) },
            type: 'COUNT_ADJUST',
          },
        }),
      ).toBe(0);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: capacity.stock.id },
          })
        ).onHandQty,
      ).toBe(12);
      expect(
        await owner.cycleCountStockClaim.count({
          where: { stockId: capacity.stock.id },
        }),
      ).toBe(1);
    });

    it('C17 revoke: a revoked warehouse assignment or role cannot post or observe', async () => {
      const approved = await approvedPlan(planFixture());
      const fresh = await planFixture();
      const openPlan = await service.createCount(
        {
          operationId: randomUUID(),
          binIds: [fresh.bin.id],
          assigneeId: staffId,
          reason: 'Observation after revocation',
        },
        platform('count_internal.create', true),
      );
      const line = await owner.cycleCountLine.findFirstOrThrow({
        where: { cycleCountId: openPlan.id },
      });
      const restore = async () => {
        await owner.platformUserWarehouse.updateMany({
          where: { platformUserId: { in: [managerId, staffId] }, warehouseId },
          data: { revokedAt: null },
        });
        await owner.platformUserRole.updateMany({
          where: { platformUserId: managerId },
          data: { revokedAt: null },
        });
      };
      try {
        await owner.platformUserWarehouse.updateMany({
          where: { platformUserId: managerId, warehouseId },
          data: { revokedAt: new Date() },
        });
        await expect(
          service.postCount(
            approved.plan.id,
            { operationId: randomUUID(), expectedVersion: approved.version },
            platform('count_adjustment.create', true),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
        // Revoking the role itself keeps the denial after the assignment is restored.
        await owner.platformUserWarehouse.updateMany({
          where: { platformUserId: managerId, warehouseId },
          data: { revokedAt: null },
        });
        await owner.platformUserRole.updateMany({
          where: { platformUserId: managerId },
          data: { revokedAt: new Date() },
        });
        await expect(
          service.postCount(
            approved.plan.id,
            { operationId: randomUUID(), expectedVersion: approved.version },
            platform('count_adjustment.create', true),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
        await restore();
        // Staff revocation blocks the blind observation too.
        await owner.platformUserWarehouse.updateMany({
          where: { platformUserId: staffId, warehouseId },
          data: { revokedAt: new Date() },
        });
        await expect(
          service.countEvidence(
            openPlan.id,
            line.id,
            evidence,
            platform('count_internal.update'),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      } finally {
        await restore();
      }
      // Restored authority can still finish the count, proving no silent state damage.
      await service.countEvidence(
        openPlan.id,
        line.id,
        evidence,
        platform('count_internal.update'),
      );
    });

    it('C18 mixed role: a Manager who is also Staff cannot post with a read/update action', async () => {
      const approved = await approvedPlan(planFixture());
      const extraRole = await owner.platformUserRole.create({
        data: {
          id: randomUUID(),
          platformUserId: managerId,
          roleId: (
            await owner.role.findFirstOrThrow({
              where: { code: 'WAREHOUSE_STAFF' },
            })
          ).id,
        },
      });
      try {
        for (const action of [
          'count_internal.read',
          'count_internal.update',
        ] as const)
          await expect(
            service.postCount(
              approved.plan.id,
              { operationId: randomUUID(), expectedVersion: approved.version },
              platform(action, true),
            ),
          ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
        // SQL bypass of the same mixed principal is denied too.
        await expect(
          app.withOrcaContext(platform('count_internal.update', true), (tx) =>
            tx.cycleCount.update({
              where: { id: approved.plan.id },
              data: {
                status: 'POSTED',
                postedAt: new Date(),
                version: { increment: 1 },
              },
            }),
          ),
        ).rejects.toThrow();
        expect(
          (
            await owner.cycleCount.findUniqueOrThrow({
              where: { id: approved.plan.id },
            })
          ).status,
        ).toBe('APPROVED');
      } finally {
        await owner.platformUserRole.delete({ where: { id: extraRole.id } });
      }
    });

    it('C05 upgrade: the migration backfills claims for active counts created before it', async () => {
      // Simulates the pre-upgrade state: an active count whose line has no claim row because the
      // claim trigger did not exist when it was created (owner seed with triggers bypassed).
      const f = await planFixture();
      const legacy = randomUUID();
      await owner.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `SET LOCAL session_replication_role = replica`,
        );
        await tx.cycleCount.create({
          data: {
            id: legacy,
            warehouseId,
            status: 'COUNTING',
            snapshotAt: new Date(),
            movementCutoffRef: `pick-short:${randomUUID()}`,
            assignedToPlatformUserId: staffId,
          },
        });
        await tx.cycleCountLine.create({
          data: {
            id: randomUUID(),
            cycleCountId: legacy,
            tenantId: f.tenant.id,
            warehouseId,
            stockId: f.stock.id,
            expectedQty: 12,
            reviewStatus: 'PENDING',
          },
        });
      });
      expect(
        await owner.cycleCountStockClaim.count({
          where: { stockId: f.stock.id },
        }),
      ).toBe(0);
      // The migration statement (same text as migration.sql §A3) backfills the missing claims.
      await owner.$executeRaw`INSERT INTO cycle_count_stock_claims(stock_id,warehouse_id,cycle_count_id)
        SELECT l.stock_id,l.warehouse_id,l.cycle_count_id FROM cycle_count_lines l
        JOIN cycle_counts c ON c.id=l.cycle_count_id AND c.warehouse_id=l.warehouse_id
        WHERE c.status <> 'POSTED' AND c.id=${legacy}::uuid
          AND NOT EXISTS(SELECT 1 FROM cycle_count_stock_claims x WHERE x.stock_id=l.stock_id)`;
      expect(
        await owner.cycleCountStockClaim.count({
          where: { stockId: f.stock.id },
        }),
      ).toBe(1);
      await expect(
        service.createCount(
          {
            operationId: randomUUID(),
            binIds: [f.bin.id],
            assigneeId: staffId,
            reason: 'Plan after upgrade backfill',
          },
          platform('count_internal.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.COUNT_OVERLAP' });
    });
    // ---------- RR regression (review 2 + 3): atomicity, immutability, selection ----------
    it('RR-01: a posted line has exactly one business movement, never a second one under a new key', async () => {
      const approved = await approvedPlan(planFixture());
      await service.postCount(
        approved.plan.id,
        { operationId: randomUUID(), expectedVersion: approved.version },
        platform('count_adjustment.create', true),
      );
      const line = approved.lines[0]!;
      await expect(
        app.withOrcaContext(platform('count_adjustment.create', true), (tx) =>
          tx.inventoryTransaction.create({
            data: {
              id: randomUUID(),
              tenantId: line.tenantId,
              warehouseId,
              productId: approved.product.id,
              stockId: approved.stock.id,
              lotId: approved.lot.id,
              binId: approved.bin.id,
              type: 'COUNT_ADJUST',
              onHandDelta: -3,
              reservedDelta: 0,
              onHandAfter: 6,
              reservedAfter: 0,
              refType: 'cycle_count_line',
              refId: line.id,
              operationKey: randomUUID(),
              actorScope: 'PLATFORM',
              actorPlatformUserId: managerId,
            },
          }),
        ),
      ).rejects.toThrow();
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: line.id, type: 'COUNT_ADJUST' },
        }),
      ).toBe(1);
    });

    it('RR-02: posting requires one committed movement and stock effect per line', async () => {
      const approved = await approvedPlan(planFixture());
      // Header-only posting must fail: no stock effect, no movement.
      await expect(
        app.withOrcaContext(platform('count_adjustment.create', true), (tx) =>
          tx.cycleCount.update({
            where: { id: approved.plan.id },
            data: {
              status: 'POSTED',
              postedAt: new Date(),
              version: { increment: 1 },
            },
          }),
        ),
      ).rejects.toThrow();
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: approved.plan.id },
          })
        ).status,
      ).toBe('APPROVED');
      // The claim survives the rejected posting attempt.
      expect(
        await owner.cycleCountStockClaim.count({
          where: { cycleCountId: approved.plan.id },
        }),
      ).toBe(1);
      // The real post still succeeds with one movement and the observed stock.
      await service.postCount(
        approved.plan.id,
        { operationId: randomUUID(), expectedVersion: approved.version },
        platform('count_adjustment.create', true),
      );
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: approved.stock.id },
          })
        ).onHandQty,
      ).toBe(9);
    });

    it('RR-03: an APPROVED count can still be resnapshotted for a recount before posting', async () => {
      const approved = await approvedPlan(planFixture());
      // Stock moved after approval: posting is stale, the Manager needs a fresh round.
      await owner.inventoryTransaction.create({
        data: {
          id: randomUUID(),
          tenantId: approved.lines[0]!.tenantId,
          warehouseId,
          stockId: approved.stock.id,
          productId: approved.product.id,
          type: 'PICK',
          onHandDelta: -1,
          reservedDelta: 0,
          onHandAfter: 11,
          reservedAfter: 0,
          refType: 'rr03-movement',
          refId: randomUUID(),
        },
      });
      await owner.inventoryStock.update({
        where: { id: approved.stock.id },
        data: { onHandQty: 11 },
      });
      await expect(
        service.postCount(
          approved.plan.id,
          { operationId: randomUUID(), expectedVersion: approved.version },
          platform('count_adjustment.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.STALE_COUNT' });
      const reset = await service.resnapshot(
        approved.plan.id,
        {
          operationId: randomUUID(),
          expectedVersion: approved.version,
          decision: 'REJECT',
          reason: 'Stock moved after approval; recount required',
        },
        platform('count_internal.update', true),
      );
      expect(reset).toMatchObject({ status: 'PLANNED', round: 2 });
      const line = await owner.cycleCountLine.findFirstOrThrow({
        where: { cycleCountId: approved.plan.id },
      });
      expect(line.observedQty).toBeNull();
      expect(line.evidenceKey).toBeNull();
      expect(line.expectedQty).toBe(11);
      const header = await owner.cycleCount.findUniqueOrThrow({
        where: { id: approved.plan.id },
      });
      expect(header.approvedByPlatformUserId).toBeNull();
      // Round 2 can be counted and posted again.
      await service.countEvidence(
        approved.plan.id,
        line.id,
        evidence,
        platform('count_internal.update'),
      );
      await service.observe(
        approved.plan.id,
        {
          operationId: randomUUID(),
          expectedVersion: reset.version,
          lineId: line.id,
          observedQty: 11,
          evidence,
          binScan: approved.bin.code,
          skuScan: approved.product.sku,
          lotScan: approved.lot.lotCode,
        },
        platform('count_internal.update'),
      );
      await service.reviewCount(
        approved.plan.id,
        {
          operationId: randomUUID(),
          expectedVersion: reset.version + 1,
          decision: 'APPROVE',
          reason: 'Round 2 reviewed',
        },
        platform('count_internal.update', true),
      );
      expect(
        (
          await service.postCount(
            approved.plan.id,
            { operationId: randomUUID(), expectedVersion: reset.version + 2 },
            platform('count_adjustment.create', true),
          )
        ).status,
      ).toBe('POSTED');
    });

    it('RR-06: a posted count freezes its lines, including expected snapshot and evidence', async () => {
      const approved = await approvedPlan(planFixture());
      await service.postCount(
        approved.plan.id,
        { operationId: randomUUID(), expectedVersion: approved.version },
        platform('count_adjustment.create', true),
      );
      const line = approved.lines[0]!;
      for (const data of [
        { expectedQty: 999 },
        { evidenceKey: 'forged-after-post' },
        { observedQty: 5, varianceQty: -7 },
        { reviewStatus: 'PENDING' as const },
      ])
        await expect(
          app.withOrcaContext(platform('count_internal.update', true), (tx) =>
            tx.cycleCountLine.update({ where: { id: line.id }, data }),
          ),
        ).rejects.toThrow();
      const row = await owner.cycleCountLine.findUniqueOrThrow({
        where: { id: line.id },
      });
      expect(row.expectedQty).toBe(12);
      expect(row.observedQty).toBe(9);
    });

    it('RR-07: the read action can look at an assigned line but never persist an observation', async () => {
      const f = await count();
      await expect(
        app.withOrcaContext(platform('count_internal.read'), (tx) =>
          tx.cycleCountLine.update({
            where: { id: f.l.id },
            data: {
              observedQty: 0,
              varianceQty: -10,
              evidenceKey: 'not-uploaded',
            },
          }),
        ),
      ).rejects.toThrow();
      const row = await owner.cycleCountLine.findUniqueOrThrow({
        where: { id: f.l.id },
      });
      expect(row.observedQty).toBeNull();
      expect(row.evidenceKey).toBeNull();
      expect(row.varianceQty).toBeNull();
      // Reading still works under the read authority.
      const listed = await service.counts(platform('count_internal.read'));
      expect(listed.items.some((row) => row.id === f.c.id)).toBe(true);
    });

    it('RR-08: a SKU plan only ever contains mapped, scannable positions', async () => {
      const mapped = await planFixture();
      await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId: mapped.tenant.id,
          warehouseId,
          productId: mapped.product.id,
          positionKind: 'LEGACY_UNMAPPED',
          onHandQty: 3,
          stockState: 'RECEIVING',
        },
      });
      const plan = await service.createCount(
        {
          operationId: randomUUID(),
          skuCodes: [mapped.product.sku],
          assigneeId: staffId,
          reason: 'SKU plan over mapped positions only',
        },
        platform('count_internal.create', true),
      );
      const lines = await owner.cycleCountLine.findMany({
        where: { cycleCountId: plan.id },
        include: { orcaStock: true },
      });
      expect(lines.length).toBe(1);
      expect(
        lines.every(
          (line) =>
            line.orcaStock.positionKind === 'LOT_BIN' &&
            !!line.orcaStock.binId &&
            !!line.orcaStock.lotId,
        ),
      ).toBe(true);
      // A filter that only resolves legacy positions is rejected instead of creating a plan.
      const legacyTenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Synthetic legacy',
          slug: randomUUID(),
        },
      });
      const legacyProduct = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId: legacyTenant.id,
          sku: randomUUID(),
          name: 'Legacy unmapped product',
          weightG: 100,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValue: '1000',
          trackExpiry: false,
        },
      });
      await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId: legacyTenant.id,
          warehouseId,
          productId: legacyProduct.id,
          positionKind: 'LEGACY_UNMAPPED',
          onHandQty: 3,
          stockState: 'RECEIVING',
        },
      });
      await expect(
        service.createCount(
          {
            operationId: randomUUID(),
            skuCodes: [legacyProduct.sku],
            assigneeId: staffId,
            reason: 'Legacy-only selection must be rejected',
          },
          platform('count_internal.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_SOURCE' });
    });

    it('RR-09: count posting cannot move reservations or rewrite stock identity fields', async () => {
      const approved = await approvedPlan(planFixture());
      const line = approved.lines[0]!;
      const attempts = [
        // Reserved increase with a matching fake after-image in the ledger.
        { onHandQty: 9, reservedQty: 3 },
        // Reserved change alone (no on-hand move).
        { reservedQty: 1 },
        // Stock identity rewrite.
        { binId: randomUUID() },
      ];
      for (const data of attempts)
        await expect(
          app.withOrcaContext(
            platform('count_adjustment.create', true),
            async (tx) => {
              await tx.inventoryStock.update({
                where: { id: approved.stock.id },
                data: { ...data, version: { increment: 1 } },
              });
              await tx.inventoryTransaction.create({
                data: {
                  id: randomUUID(),
                  tenantId: line.tenantId,
                  warehouseId,
                  productId: approved.product.id,
                  stockId: approved.stock.id,
                  lotId: approved.lot.id,
                  binId: approved.bin.id,
                  type: 'COUNT_ADJUST',
                  onHandDelta: 9 - 12,
                  reservedDelta: 0,
                  onHandAfter: 9,
                  reservedAfter: 3,
                  refType: 'cycle_count_line',
                  refId: line.id,
                  operationKey: randomUUID(),
                  actorScope: 'PLATFORM',
                  actorPlatformUserId: managerId,
                },
              });
              await tx.cycleCount.update({
                where: { id: approved.plan.id },
                data: {
                  status: 'POSTED',
                  postedAt: new Date(),
                  version: { increment: 1 },
                },
              });
            },
          ),
        ).rejects.toThrow();
      const stock = await owner.inventoryStock.findUniqueOrThrow({
        where: { id: approved.stock.id },
      });
      expect(stock.onHandQty).toBe(12);
      expect(stock.reservedQty).toBe(0);
      expect(stock.binId).toBe(approved.bin.id);
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: approved.plan.id },
          })
        ).status,
      ).toBe('APPROVED');
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: line.id, type: 'COUNT_ADJUST' },
        }),
      ).toBe(0);
      expect(
        await owner.cycleCountStockClaim.count({
          where: { cycleCountId: approved.plan.id },
        }),
      ).toBe(1);
      // The legitimate post still works and leaves reservations untouched.
      await service.postCount(
        approved.plan.id,
        { operationId: randomUUID(), expectedVersion: approved.version },
        platform('count_adjustment.create', true),
      );
      const after = await owner.inventoryStock.findUniqueOrThrow({
        where: { id: approved.stock.id },
      });
      expect(after.onHandQty).toBe(9);
      expect(after.reservedQty).toBe(0);
    });

    it('denies Staff count posting and count approval at the database boundary', async () => {
      const f = await count();
      await expect(
        app.withOrcaContext(platform('inventory.update'), (tx) =>
          tx.cycleCount.update({
            where: { id: f.c.id },
            data: {
              status: 'POSTED',
              postedAt: new Date(),
              version: { increment: 1 },
            },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        app.withOrcaContext(
          { ...platform('count_adjustment.create'), platformUserId: staffId },
          (tx) =>
            tx.cycleCount.update({
              where: { id: f.c.id },
              data: {
                status: 'POSTED',
                postedAt: new Date(),
                version: { increment: 1 },
              },
            }),
        ),
      ).rejects.toThrow();
      // Manager cannot write the ledger balance through a snapshot action.
      await expect(
        app.withOrcaContext(platform('count_internal.create', true), (tx) =>
          tx.inventoryStock.update({
            where: { id: f.stock.id },
            data: { onHandQty: 99 },
          }),
        ),
      ).rejects.toThrow();
    });
    it('Owner request does not change stock and revoke blocks Manager approval', async () => {
      const f = await fixture();
      const input = {
        operationId: randomUUID(),
        stockId: f.stock.id,
        qty: 3,
        reason: 'Near expiry disposal',
        authorizationMode: 'CONSENT' as const,
      };
      const d = await service.requestDisposal(
        input,
        seller('disposition.create'),
      );
      expect(
        await service.requestDisposal(input, seller('disposition.create')),
      ).toEqual(d);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(10);
      await service.revokeDisposal(
        d.id,
        { operationId: randomUUID(), expectedVersion: 1 },
        seller('disposition.update'),
      );
      await expect(
        service.reviewDisposal(
          d.id,
          {
            operationId: randomUUID(),
            expectedVersion: 2,
            decision: 'APPROVE',
            reason: 'Manager reviewed',
          },
          platform('disposition.update', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_STATE' });
    });
    it('rejects expired policy and Staff-forged disposal approval', async () => {
      const f = await fixture();
      await expect(
        service.requestDisposal(
          {
            operationId: randomUUID(),
            stockId: f.stock.id,
            qty: 3,
            reason: 'Expired policy',
            authorizationMode: 'POLICY',
            policyExceptionCode: 'EXPIRED',
            policyExpiresAt: '2000-01-01T00:00:00Z',
          },
          seller('disposition.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.POLICY_EXPIRED' });
      const d = await service.requestDisposal(
        {
          operationId: randomUUID(),
          stockId: f.stock.id,
          qty: 2,
          reason: 'Owner authorized',
          authorizationMode: 'CONSENT',
        },
        seller('disposition.create'),
      );
      await expect(
        app.withOrcaContext(platform('inventory.update'), (tx) =>
          tx.stockDispositionRequest.update({
            where: { id: d.id },
            data: {
              status: 'APPROVED',
              approvedByPlatformUserId: staffId,
              version: { increment: 1 },
            },
          }),
        ),
      ).rejects.toThrow();
    });
    it('rolls back physical disposal if its contracted tariff is missing', async () => {
      const f = await fixture();
      const d = await service.requestDisposal(
        {
          operationId: randomUUID(),
          stockId: f.stock.id,
          qty: 2,
          reason: 'Owner authorized',
          authorizationMode: 'CONSENT',
        },
        seller('disposition.create'),
      );
      await service.reviewDisposal(
        d.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          decision: 'APPROVE',
          reason: 'Manager verified',
        },
        platform('disposition.update', true),
      );
      await service.disposalEvidence(
        d.id,
        evidence,
        platform('inventory.update'),
      );
      await expect(
        service.executeDisposal(
          d.id,
          {
            operationId: randomUUID(),
            expectedVersion: 2,
            binScan: f.bin.code,
            skuScan: f.product.sku,
            lotScan: f.lot.lotCode,
            evidence,
          },
          platform('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.DISPOSAL_TARIFF_REQUIRED' });
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(10);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: d.id, type: 'DISPOSE' },
        }),
      ).toBe(0);
      expect(
        (
          await owner.stockDispositionRequest.findUniqueOrThrow({
            where: { id: d.id },
          })
        ).status,
      ).toBe('APPROVED');
    });
    async function contract() {
      const adminId = await principals.platformUser('ORCA_ADMIN');
      const code = randomUUID();
      const plan = await owner.subscriptionPlan.create({
        data: {
          id: randomUUID(),
          code,
          name: 'Synthetic plan',
          orderQuota: 100,
          apiCallQuota: 0,
        },
      });
      const version = await owner.servicePlanVersion.create({
        data: {
          id: randomUUID(),
          planId: plan.id,
          versionNo: 1,
          monthlyFeeVnd: '0',
          salesOrderAllowance: 100,
          storageAllowanceM3: '0',
          warehouseAllowance: 1,
          includedServices: {},
          effectiveFrom: new Date('2026-01-01'),
          publishedByPlatformUserId: adminId,
        },
      });
      const tariff = await owner.serviceTariffVersion.create({
        data: {
          id: randomUUID(),
          code,
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'DRAFT',
          publishedByPlatformUserId: adminId,
        },
      });
      await owner.serviceTariffLine.create({
        data: {
          id: randomUUID(),
          tariffVersionId: tariff.id,
          feeType: 'DISPOSAL',
          unit: 'UNIT',
          lowerBound: '0',
          unitPriceVnd: '250',
          roundingPolicy: { version: 1, rounding: 'CEIL_VND' },
        },
      });
      await owner.serviceTariffVersion.update({
        where: { id: tariff.id },
        data: { status: 'PUBLISHED' },
      });
      const freight = await owner.sellerFreightTariffVersion.create({
        data: {
          id: randomUUID(),
          code,
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'PUBLISHED',
          referenceBasis: {},
        },
      });
      const c = await owner.sellerContract.create({
        data: {
          id: randomUUID(),
          tenantId,
          contractKind: 'CUSTOM',
          agreementVersionRef: 'Synthetic Sprint5',
          planVersionId: version.id,
          serviceTariffVersionId: tariff.id,
          freightTariffVersionId: freight.id,
          status: 'CONFIRMED',
          confirmedByPlatformUserId: adminId,
          confirmedAt: new Date('2026-01-01'),
          signedEvidenceKey: 'synthetic-private-contract',
          effectiveFrom: new Date('2026-01-01'),
          depositRequiredVnd: '0',
          creditLimitVnd: '5000000',
          claimCapVnd: '1000000',
        },
      });
      await owner.tenant.update({
        where: { id: tenantId },
        data: { currentContractId: c.id },
      });
      return c;
    }
    it('commits approved disposal and one durable fee intent on concurrent retry', async () => {
      await contract();
      const f = await fixture();
      const d = await service.requestDisposal(
        {
          operationId: randomUUID(),
          stockId: f.stock.id,
          qty: 2,
          reason: 'Owner explicit destruction consent',
          authorizationMode: 'CONSENT',
        },
        seller('disposition.create'),
      );
      await service.reviewDisposal(
        d.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          decision: 'APPROVE',
          reason: 'Manager inspected lot',
        },
        platform('disposition.update', true),
      );
      await service.disposalEvidence(
        d.id,
        evidence,
        platform('inventory.update'),
      );
      const input = {
        operationId: randomUUID(),
        expectedVersion: 2,
        binScan: f.bin.code,
        skuScan: f.product.sku,
        lotScan: f.lot.lotCode,
        evidence,
      };
      const results = await Promise.all([
        service.executeDisposal(d.id, input, platform('inventory.update')),
        service.executeDisposal(d.id, input, platform('inventory.update')),
      ]);
      expect(results[0]).toEqual(results[1]);
      expect(results[0]?.status).toBe('EXECUTED');
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(8);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: d.id, type: 'DISPOSE' },
        }),
      ).toBe(1);
      const intents = await owner.outboxEvent.findMany({
        where: { aggregateId: d.id, type: 'billing.service_requested' },
      });
      expect(intents).toHaveLength(1);
      expect(intents[0]?.payload).toMatchObject({
        type: 'DISPOSAL',
        qty: '2',
        refType: 'STOCK_DISPOSITION',
        refId: d.id,
        tenantId,
      });
    });
    async function pickedSource() {
      const f = await fixture();
      const parent = await owner.order.create({
        data: {
          id: randomUUID(),
          tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'SYNTHETIC',
          recipientName: 'Synthetic',
          recipientPhone: '0000000000',
          recipientAddress: 'Synthetic',
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER',
          customerShippingFee: 0,
          status: 'CANCELLED',
        },
      });
      const original = await owner.orderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          orderId: parent.id,
          productId: f.product.id,
          qty: 2,
          unitPrice: 0,
        },
      });
      const parcel = await owner.fulfillmentOrder.create({
        data: {
          id: randomUUID(),
          tenantId,
          parentOrderId: parent.id,
          warehouseId,
          sequenceNo: 1,
          codAmount: 0,
          chargeableWeightG: 100,
          status: 'CANCELLED',
        },
      });
      const item = await owner.fulfillmentOrderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          fulfillmentOrderId: parcel.id,
          productId: f.product.id,
          qty: 2,
          warehouseId,
          parentOrderItemId: original.id,
        },
      });
      const line = await owner.fulfillmentItemLot.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          fulfillmentItemId: item.id,
          productId: f.product.id,
          lotId: f.lot.id,
          binId: f.bin.id,
          stockId: f.stock.id,
          allocatedQty: 2,
          pickedQty: 2,
          returnedQty: 0,
        },
      });
      const proof = await owner.pickConfirmation.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          fulfillmentItemLotId: line.id,
          qty: 2,
          pickedByPlatformUserId: staffId,
          pickedAt: new Date(),
          operationKey: randomUUID(),
        },
      });
      await owner.inventoryStock.update({
        where: { id: f.stock.id },
        data: { onHandQty: 8 },
      });
      await owner.inventoryTransaction.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          productId: f.product.id,
          stockId: f.stock.id,
          lotId: f.lot.id,
          binId: f.bin.id,
          type: 'PICK',
          onHandDelta: -2,
          reservedDelta: -2,
          onHandAfter: 8,
          reservedAfter: 0,
          refType: 'pick_confirmation',
          refId: proof.id,
          operationKey: randomUUID(),
          actorScope: 'PLATFORM',
          actorPlatformUserId: staffId,
        },
      });
      return { ...f, proof, line, parcel };
    }
    it('restores partial cancelled picks once, preserving picked quantity and bounded cumulative tasks', async () => {
      const f = await pickedSource();
      await owner.binLocation.update({
        where: { id: f.bin.id },
        data: {
          maxWeightG: BigInt(f.stock.unitWeightG!) * 9n,
          maxVolumeM3: f.stock.unitVolumeM3!.mul(9),
        },
      });
      const request = {
        operationId: randomUUID(),
        pickConfirmationId: f.proof.id,
        toBinId: f.bin.id,
        assigneeId: staffId,
        qty: 1,
        reason: 'Cancelled picked parcel',
      };
      const t = await service.requestPutback(
        request,
        platform('execution.create', true),
      );
      const [space] = await owner.$queryRaw<{ exact: boolean }[]>`
        SELECT (free_weight=0 AND free_volume=0) AS exact
        FROM public.orca_operational_bin_space(${warehouseId}::uuid,${f.bin.id}::uuid)
      `;
      expect(space?.exact).toBe(true);
      const input = {
        operationId: randomUUID(),
        expectedVersion: 1,
        binScan: f.bin.code,
        skuScan: f.product.sku,
        lotScan: f.lot.lotCode,
      };
      await Promise.all([
        service.confirmPutback(t.id, input, platform('inventory.update')),
        service.confirmPutback(t.id, input, platform('inventory.update')),
      ]);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(9);
      expect(
        await owner.fulfillmentItemLot.findUniqueOrThrow({
          where: { id: f.line.id },
        }),
      ).toMatchObject({ pickedQty: 2, returnedQty: 1 });
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: t.id, type: 'PUTBACK' },
        }),
      ).toBe(1);
      await expect(
        service.requestPutback(
          { ...request, operationId: randomUUID(), qty: 2 },
          platform('execution.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_QUANTITY' });
    });
    it('blocks active parcel restoration and requires quarantine when the lot is recalled after planning', async () => {
      const f = await pickedSource();
      await owner.fulfillmentOrder.update({
        where: { id: f.parcel.id },
        data: { status: 'PICKED' },
      });
      const request = {
        operationId: randomUUID(),
        pickConfirmationId: f.proof.id,
        toBinId: f.bin.id,
        assigneeId: staffId,
        qty: 2,
        reason: 'Cancelled picked parcel',
      };
      await expect(
        service.requestPutback(request, platform('execution.create', true)),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_SOURCE' });
      await owner.fulfillmentOrder.update({
        where: { id: f.parcel.id },
        data: { status: 'CANCELLED' },
      });
      const t = await service.requestPutback(
        request,
        platform('execution.create', true),
      );
      await owner.productLot.update({
        where: { id: f.lot.id },
        data: { status: 'RECALLED' },
      });
      const input = {
        operationId: randomUUID(),
        expectedVersion: 1,
        binScan: f.bin.code,
        skuScan: f.product.sku,
        lotScan: f.lot.lotCode,
      };
      await expect(
        service.confirmPutback(t.id, input, platform('inventory.update')),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_DESTINATION' });
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId,
          code: randomUUID(),
          zoneType: 'QUARANTINE',
          isActive: true,
        },
      });
      const bin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId,
          zoneId: zone.id,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: 1000000n,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
      await service.retargetPutback(
        t.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          toBinId: bin.id,
          assigneeId: staffId,
          reason: 'Recall requires quarantine',
        },
        platform('execution.update', true),
      );
      await service.confirmPutback(
        t.id,
        {
          ...input,
          operationId: randomUUID(),
          expectedVersion: 2,
          binScan: bin.code,
        },
        platform('inventory.update'),
      );
      expect(
        await owner.inventoryStock.findFirstOrThrow({
          where: { binId: bin.id, lotId: f.lot.id },
        }),
      ).toMatchObject({ stockState: 'QUARANTINE', onHandQty: 2 });
    });
  },
);
