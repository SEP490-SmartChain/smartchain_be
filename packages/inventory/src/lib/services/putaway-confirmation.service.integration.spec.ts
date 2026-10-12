import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@smartchain/db';
import { InventoryClock } from '../adapters/inventory-clock';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { AsnArrivalService } from './asn-arrival.service';
import { ReceiptCountService } from './receipt-count.service';
import { ReceiptInspectionService } from './receipt-inspection.service';
import { ReceiptReviewService } from './receipt-review.service';
import { ReceiptStockService } from './receipt-stock.service';
import { PrismaInventoryFacade } from './prisma-inventory-facade';
import { PutawayPlanningService } from './putaway-planning.service';
import { PutawayConfirmationService } from './putaway-confirmation.service';
import { putawayCommand } from '../domain/putaway-confirmation';

function testUrl(name: string): string {
  const value = process.env[name];
  if (!value || process.env['ORCA_DISPOSABLE_DB'] !== '1')
    throw new Error('Explicit disposable DB required');
  const url = new URL(value);
  if (
    !url.pathname.endsWith('_test') ||
    !['localhost', '127.0.0.1'].includes(url.hostname)
  )
    throw new Error('Only loopback *_test database');
  return value;
}
const enabled = Boolean(
  process.env['INVENTORY_TEST_OWNER_URL'] &&
    process.env['INVENTORY_TEST_APP_URL'] &&
    process.env['INVENTORY_TEST_WORKER_URL'],
);
(enabled ? describe : describe.skip)(
  'SS-1078 assigned physical putaway with restricted PostgreSQL',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      worker: PrismaService,
      principals: IntegrationPrincipals,
      planner: PutawayPlanningService;
    let staff: string, manager: string;
    const clock: InventoryClock = {
      now: () => new Date('2026-10-12T10:00:00Z'),
    };
    const context = (
      warehouseId: string,
      action: OrcaRlsContext['action'],
      actor = staff,
    ): OrcaRlsContext => ({
      actorScope: 'PLATFORM',
      platformUserId: actor,
      warehouseId,
      action,
    });

    async function warehouse(capacities: readonly number[] = [1000]) {
      const id = randomUUID();
      await owner.warehouse.create({
        data: {
          id,
          code: `PLAN-${id}`,
          name: 'Disposable putaway warehouse',
          address: 'Fixture street',
          provinceCode: '01',
          wardCode: '001',
          latitude: 21,
          longitude: 105,
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          dailyCapacity: 1000,
        },
      });
      await principals.assignWarehouse(staff, id);
      await principals.assignWarehouse(manager, id);
      const storage = await owner.warehouseZone.create({
        data: {
          warehouseId: id,
          code: 'STORAGE',
          zoneType: 'STORAGE',
          isActive: true,
        },
      });
      const bins = [];
      for (const [index, capacity] of capacities.entries())
        bins.push(
          await owner.binLocation.create({
            data: {
              warehouseId: id,
              zoneId: storage.id,
              code: `ST-${index}`,
              barcode: randomUUID(),
              maxWeightG: BigInt(capacity),
              maxVolumeM3: '10',
              isActive: true,
            },
          }),
        );
      return { id, bins };
    }
    async function received(
      w: Awaited<ReturnType<typeof warehouse>>,
      qty = 7,
      ready = true,
      sellerId?: string,
    ) {
      const tenantId = sellerId ?? randomUUID();
      if (!sellerId)
        await owner.tenant.create({
          data: {
            id: tenantId,
            name: 'Putaway seller',
            slug: `putaway-${tenantId}`,
          },
        });
      const seller = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      const product = await owner.product.create({
        data: {
          tenantId,
          sku: `SKU-${randomUUID()}`,
          name: 'Putaway product',
          weightG: 100,
          lengthCm: '10',
          widthCm: '10',
          heightCm: '10',
          declaredValue: '10000',
          trackLot: true,
        },
      });
      const asn = await owner.inboundShipment.create({
        data: {
          tenantId,
          warehouseId: w.id,
          asnCode: `PLAN-${randomUUID()}`,
          status: 'SUBMITTED',
          submittedAt: clock.now(),
          cartonLabelRefs: [],
          createdByUserId: seller,
        },
      });
      const line = await owner.inboundLine.create({
        data: {
          tenantId,
          warehouseId: w.id,
          inboundShipmentId: asn.id,
          productId: product.id,
          lineNo: 1,
          declaredQty: qty,
        },
      });
      const arrival = new AsnArrivalService(app, clock);
      await arrival.checkIn(asn.id, 1, context(w.id, 'asn_arrival.create'));
      const counts = new ReceiptCountService(app, clock);
      const counted = await counts.record(
        asn.id,
        {
          operationKey: randomUUID(),
          expectedVersion: 1,
          inboundLineId: line.id,
          receivedQty: qty,
          lots: [{ lotCode: `LOT-${randomUUID()}`, receivedQty: qty }],
        },
        context(w.id, 'asn_count.create'),
      );
      const recordId = counted.lots[0]?.recordId;
      if (!recordId) throw new Error('Physical record required');
      const record = await owner.receivingRecord.findUniqueOrThrow({
        where: { id: recordId },
      });
      if (!ready)
        return {
          tenantId,
          record,
          product,
          stockId: undefined,
          fromBinId: undefined,
        };
      await new ReceiptInspectionService(app, clock).propose(
        asn.id,
        recordId,
        {
          operationKey: randomUUID(),
          expectedVersion: 2,
          acceptedQty: qty,
          quarantinedQty: 0,
          rejectedQty: 0,
          reasonCode: 'NONE',
          reason: '',
          photoIds: [],
        },
        context(w.id, 'asn_qc.create'),
      );
      const review = new ReceiptReviewService(app, clock),
        state = await review.get(
          asn.id,
          context(w.id, 'asn_review.read', manager),
        );
      await review.decide(
        asn.id,
        {
          operationKey: randomUUID(),
          expectedVersion: state.receiptVersion,
          decision: 'APPROVE',
          reason: 'Verified actual count and current lot QC',
          inspectionIds: state.inspectionIds,
          discrepancyIds: state.discrepancyIds,
        },
        context(w.id, 'asn_review.create', manager),
      );
      const z = await owner.warehouseZone.create({
        data: {
          warehouseId: w.id,
          code: randomUUID(),
          zoneType: 'RECEIVING',
          isActive: true,
        },
      });
      const bin = await owner.binLocation.create({
        data: {
          warehouseId: w.id,
          zoneId: z.id,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: 1000000n,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
      const stock = new ReceiptStockService(
          app,
          new PrismaInventoryFacade(app, clock),
        ),
        current = await stock.get(asn.id, recordId, context(w.id, 'asn.read'));
      const posted = await stock.post(
        asn.id,
        recordId,
        {
          operationKey: randomUUID(),
          expectedVersion: current.receiptVersion,
          binId: bin.id,
        },
        context(w.id, 'inventory.update'),
      );
      return {
        tenantId,
        record: await owner.receivingRecord.findUniqueOrThrow({
          where: { id: recordId },
        }),
        product,
        stockId: posted.items[0]?.stockId,
        fromBinId: bin.id,
      };
    }
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('INVENTORY_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: testUrl('INVENTORY_TEST_APP_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: testUrl('INVENTORY_TEST_WORKER_URL') } },
      });
      for (const client of [app, worker]) {
        const [role] = await client.$queryRaw<
          { rolsuper: boolean; rolbypassrls: boolean }[]
        >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
        expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
      }
      principals = new IntegrationPrincipals(owner);
      staff = await principals.platformUser('WAREHOUSE_STAFF');
      manager = await principals.platformUser('WAREHOUSE_MANAGER');
      planner = new PutawayPlanningService(worker, clock);
    });
    afterAll(async () => {
      await app?.$disconnect();
      await worker?.$disconnect();
      await owner?.$disconnect();
    });

    const service = () =>
      new PutawayConfirmationService(
        app,
        new PrismaInventoryFacade(app, clock),
      );
    async function taskFixture(capacities: readonly number[] = [1000]) {
      const w = await warehouse(capacities),
        f = await received(w),
        planned = await planner.generate(f.record.id, f.tenantId);
      const task = await owner.putawayTask.findUniqueOrThrow({
        where: { id: planned.taskIds[0] },
      });
      const from = await owner.binLocation.findUniqueOrThrow({
          where: { id: task.fromBinId ?? '' },
        }),
        to = await owner.binLocation.findUniqueOrThrow({
          where: { id: task.toBinId },
        }),
        lot = await owner.productLot.findUniqueOrThrow({
          where: { id: task.lotId },
        });
      const input = {
        operationKey: randomUUID(),
        expectedVersion: 2,
        fromBinScan: from.code,
        toBinScan: to.code,
        skuScan: f.product.sku,
        lotScan: lot.lotCode,
        qty: task.qty,
      };
      return { w, f, task, input };
    }
    async function claim(
      f: Awaited<ReturnType<typeof taskFixture>>,
      actor = staff,
    ) {
      return service().assign(
        f.task.id,
        { operationKey: randomUUID(), expectedVersion: 1, assigneeId: actor },
        context(f.w.id, 'putaway.update', actor),
      );
    }
    it('claims and confirms actual scanned goods atomically without changing review/count evidence', async () => {
      const f = await taskFixture(),
        original = await owner.receivingRecord.findUniqueOrThrow({
          where: { id: f.f.record.id },
        });
      expect(
        (await service().list(context(f.w.id, 'putaway.read'))).items[0],
      ).toMatchObject({ status: 'OPEN', qty: 7, sku: f.f.product.sku });
      await claim(f);
      expect(
        await service().confirm(
          f.task.id,
          f.input,
          context(f.w.id, 'inventory.update'),
        ),
      ).toMatchObject({ status: 'COMPLETED', confirmedQty: 7, version: 3 });
      expect(
        await owner.receivingRecord.findUniqueOrThrow({
          where: { id: f.f.record.id },
        }),
      ).toEqual(original);
      const stocks = await owner.inventoryStock.findMany({
        where: { warehouseId: f.w.id },
        orderBy: { stockState: 'asc' },
      });
      expect(stocks.map((x) => [x.stockState, x.onHandQty])).toEqual([
        ['RECEIVING', 0],
        ['SELLABLE', 7],
      ]);
      const ledger = await owner.inventoryTransaction.findMany({
        where: { refId: f.task.id, type: 'PUTAWAY' },
        orderBy: { onHandDelta: 'asc' },
      });
      expect(ledger.map((x) => x.onHandDelta)).toEqual([-7, 7]);
      expect(ledger.every((x) => x.actorPlatformUserId === staff)).toBe(true);
      expect(
        await owner.putawayAction.count({ where: { taskId: f.task.id } }),
      ).toBe(2);
    });
    it('returns an exact committed retry; rejects changed scans, operation or revision without another move', async () => {
      const f = await taskFixture();
      await claim(f);
      const result = await service().confirm(
        f.task.id,
        f.input,
        context(f.w.id, 'inventory.update'),
      );
      expect(
        await service().confirm(
          f.task.id,
          f.input,
          context(f.w.id, 'inventory.update'),
        ),
      ).toEqual(result);
      for (const change of [
        { qty: 6 },
        { toBinScan: 'wrong' },
        { expectedVersion: 3 },
        { operationKey: randomUUID() },
      ])
        await expect(
          service().confirm(
            f.task.id,
            { ...f.input, ...change },
            context(f.w.id, 'inventory.update'),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.task.id, type: 'PUTAWAY' },
        }),
      ).toBe(2);
    });
    it.each(['fromBinScan', 'toBinScan', 'skuScan', 'lotScan'] as const)(
      'rejects incorrect %s and rolls back all evidence',
      async (field) => {
        const f = await taskFixture();
        await claim(f);
        await expect(
          service().confirm(
            f.task.id,
            { ...f.input, [field]: 'wrong-scan' },
            context(f.w.id, 'inventory.update'),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
        expect(
          await owner.putawayAction.count({
            where: { taskId: f.task.id, kind: 'CONFIRM' },
          }),
        ).toBe(0);
        expect(
          await owner.putawayTask.findUniqueOrThrow({
            where: { id: f.task.id },
          }),
        ).toMatchObject({ status: 'ASSIGNED', version: 2, confirmedQty: 0 });
      },
    );
    it('Manager assigns a live Staff but cannot confirm; Staff cannot assign others', async () => {
      const f = await taskFixture(),
        other = await principals.platformUser('WAREHOUSE_STAFF');
      await principals.assignWarehouse(other, f.w.id);
      await expect(
        service().assign(
          f.task.id,
          { operationKey: randomUUID(), expectedVersion: 1, assigneeId: other },
          context(f.w.id, 'putaway.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_FORBIDDEN' });
      await service().assign(
        f.task.id,
        { operationKey: randomUUID(), expectedVersion: 1, assigneeId: staff },
        context(f.w.id, 'putaway.update', manager),
      );
      await expect(
        service().confirm(
          f.task.id,
          f.input,
          context(f.w.id, 'inventory.update', manager),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_FORBIDDEN' });
      await expect(
        service().confirm(
          f.task.id,
          f.input,
          context(f.w.id, 'inventory.update', other),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
      expect(
        (await service().list(context(f.w.id, 'putaway.read', other))).items,
      ).toEqual([]);
    });
    it('assignment retry is immutable and stale competing claim cannot reassign', async () => {
      const f = await taskFixture(),
        input = {
          operationKey: randomUUID(),
          expectedVersion: 1,
          assigneeId: staff,
        };
      const first = await service().assign(
        f.task.id,
        input,
        context(f.w.id, 'putaway.update'),
      );
      expect(
        await service().assign(
          f.task.id,
          input,
          context(f.w.id, 'putaway.update'),
        ),
      ).toEqual(first);
      await expect(
        service().assign(
          f.task.id,
          { ...input, expectedVersion: 2 },
          context(f.w.id, 'putaway.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
      await expect(claim(f)).rejects.toMatchObject({
        code: 'INBOUND.PUTAWAY_CONFLICT',
      });
    });
    it('two scanners serialize and only one operation can post physical stock', async () => {
      const f = await taskFixture();
      await claim(f);
      const results = await Promise.allSettled(
        [f.input, { ...f.input, operationKey: randomUUID() }].map((i) =>
          service().confirm(f.task.id, i, context(f.w.id, 'inventory.update')),
        ),
      );
      expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.task.id, type: 'PUTAWAY' },
        }),
      ).toBe(2);
    });
    it('duplicate concurrent lost-reply retry converges to one durable result', async () => {
      const f = await taskFixture();
      await claim(f);
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          service().confirm(
            f.task.id,
            f.input,
            context(f.w.id, 'inventory.update'),
          ),
        ),
      );
      expect(
        results.every((x) => JSON.stringify(x) === JSON.stringify(results[0])),
      ).toBe(true);
      expect(
        await owner.putawayAction.count({
          where: { taskId: f.task.id, kind: 'CONFIRM' },
        }),
      ).toBe(1);
    });
    it('revoked warehouse assignment denies a successful operation replay', async () => {
      const f = await taskFixture();
      await claim(f);
      await service().confirm(
        f.task.id,
        f.input,
        context(f.w.id, 'inventory.update'),
      );
      await owner.platformUserWarehouse.updateMany({
        where: { warehouseId: f.w.id, platformUserId: staff, revokedAt: null },
        data: { revokedAt: clock.now() },
      });
      await expect(
        service().confirm(
          f.task.id,
          f.input,
          context(f.w.id, 'inventory.update'),
        ),
      ).rejects.toBeDefined();
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.task.id, type: 'PUTAWAY' },
        }),
      ).toBe(2);
    });
    it('recalled lot cannot become SELLABLE', async () => {
      const f = await taskFixture();
      await claim(f);
      await owner.productLot.update({
        where: { id: f.task.lotId },
        data: { status: 'RECALLED' },
      });
      await expect(
        service().confirm(
          f.task.id,
          f.input,
          context(f.w.id, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
      expect(
        await owner.inventoryStock.count({
          where: { warehouseId: f.w.id, stockState: 'SELLABLE' },
        }),
      ).toBe(0);
    });
    it('partial/different task quantities are refused without completing the assignment', async () => {
      const f = await taskFixture();
      await claim(f);
      for (const qty of [1, 6, 8])
        await expect(
          service().confirm(
            f.task.id,
            { ...f.input, qty },
            context(f.w.id, 'inventory.update'),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
      expect(
        await owner.putawayTask.findUniqueOrThrow({ where: { id: f.task.id } }),
      ).toMatchObject({ status: 'ASSIGNED', confirmedQty: 0 });
    });
    it('raw task completion cannot manufacture physical scan evidence', async () => {
      const f = await taskFixture();
      await claim(f);
      await expect(
        app.withOrcaContext(context(f.w.id, 'inventory.update'), (tx) =>
          tx.putawayTask.update({
            where: { id: f.task.id },
            data: { status: 'COMPLETED', confirmedQty: 7, version: 3 },
          }),
        ),
      ).rejects.toBeDefined();
      expect(
        await owner.putawayTask.findUniqueOrThrow({ where: { id: f.task.id } }),
      ).toMatchObject({ status: 'ASSIGNED', version: 2 });
    });
    it('scan proof and completion without P3 paired movement rolls back at commit', async () => {
      const f = await taskFixture();
      await claim(f);
      const c = putawayCommand(f.task.id, staff, f.input, 'CONFIRM');
      await expect(
        app.withOrcaContext(context(f.w.id, 'inventory.update'), async (tx) => {
          await tx.putawayAction.create({
            data: {
              tenantId: f.f.tenantId,
              warehouseId: f.w.id,
              taskId: f.task.id,
              actorId: staff,
              assigneeId: staff,
              kind: 'CONFIRM',
              expectedVersion: 2,
              operationKey: c.key,
              requestHash: c.hash,
              fromBinScan: f.input.fromBinScan,
              toBinScan: f.input.toBinScan,
              skuScan: f.input.skuScan,
              lotScan: f.input.lotScan,
              qty: 7,
            },
          });
          await tx.putawayTask.update({
            where: { id: f.task.id },
            data: { status: 'COMPLETED', confirmedQty: 7, version: 3 },
          });
        }),
      ).rejects.toBeDefined();
      expect(
        await owner.putawayAction.count({
          where: { taskId: f.task.id, kind: 'CONFIRM' },
        }),
      ).toBe(0);
    });
    it('scan evidence remains immutable even to owner after a successful commit', async () => {
      const f = await taskFixture();
      await claim(f);
      await service().confirm(
        f.task.id,
        f.input,
        context(f.w.id, 'inventory.update'),
      );
      const proof = await owner.putawayAction.findFirstOrThrow({
        where: { taskId: f.task.id, kind: 'CONFIRM' },
      });
      await expect(
        owner.putawayAction.update({
          where: { id: proof.id },
          data: { qty: 1 },
        }),
      ).rejects.toBeDefined();
      await expect(
        owner.putawayAction.delete({ where: { id: proof.id } }),
      ).rejects.toBeDefined();
    });
    it('mixed tenant, wrong warehouse and unrelated roles fail closed', async () => {
      const f = await taskFixture(),
        w = await warehouse(),
        ops = await principals.platformUser('OPS_DISPATCHER');
      await principals.assignWarehouse(ops, f.w.id);
      await expect(
        service().list({
          ...context(f.w.id, 'putaway.read'),
          tenantId: f.f.tenantId,
        }),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_FORBIDDEN' });
      await expect(
        service().assign(
          f.task.id,
          { operationKey: randomUUID(), expectedVersion: 1, assigneeId: staff },
          context(w.id, 'putaway.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_NOT_FOUND' });
      await expect(
        service().list(context(f.w.id, 'putaway.read', ops)),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_FORBIDDEN' });
    });

    it('changed destination capacity rolls back completion, proof and both physical movements', async () => {
      const f = await taskFixture();
      await claim(f);
      await owner.binLocation.update({
        where: { id: f.task.toBinId },
        data: { maxWeightG: 1n },
      });
      await expect(
        service().confirm(
          f.task.id,
          f.input,
          context(f.w.id, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
      expect(
        await owner.putawayTask.findUniqueOrThrow({ where: { id: f.task.id } }),
      ).toMatchObject({ status: 'ASSIGNED', version: 2 });
      expect(
        await owner.putawayAction.count({
          where: { taskId: f.task.id, kind: 'CONFIRM' },
        }),
      ).toBe(0);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.task.id, type: 'PUTAWAY' },
        }),
      ).toBe(0);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.f.stockId },
          })
        ).onHandQty,
      ).toBe(7);
    });
    it('expired physical lot is refused with the same saved task', async () => {
      const f = await taskFixture();
      await claim(f);
      await owner.productLot.update({
        where: { id: f.task.lotId },
        data: { expiresOn: new Date('2020-01-01T00:00:00Z') },
      });
      await expect(
        service().confirm(
          f.task.id,
          f.input,
          context(f.w.id, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
    });
    it('inactive warehouse prevents assigned goods from becoming sellable', async () => {
      const f = await taskFixture();
      await claim(f);
      await owner.warehouse.update({
        where: { id: f.w.id },
        data: { status: 'INACTIVE' },
      });
      await expect(
        service().confirm(
          f.task.id,
          f.input,
          context(f.w.id, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
    });
    it('split tasks conserve recognized quantity and each destination posts only its own part', async () => {
      const f = await taskFixture([400, 400]),
        tasks = await owner.putawayTask.findMany({
          where: { receivingRecordId: f.f.record.id },
          include: { orcaToBin: true },
          orderBy: { qty: 'desc' },
        });
      expect(tasks.map((t) => t.qty)).toEqual([4, 3]);
      for (const t of tasks) {
        await service().assign(
          t.id,
          { operationKey: randomUUID(), expectedVersion: 1, assigneeId: staff },
          context(f.w.id, 'putaway.update'),
        );
        await service().confirm(
          t.id,
          {
            ...f.input,
            operationKey: randomUUID(),
            toBinScan: t.orcaToBin.code,
            qty: t.qty,
          },
          context(f.w.id, 'inventory.update'),
        );
      }
      const stocks = await owner.inventoryStock.findMany({
        where: { warehouseId: f.w.id },
      });
      expect(
        stocks
          .filter((t) => t.stockState === 'SELLABLE')
          .reduce((a, b) => a + b.onHandQty, 0),
      ).toBe(7);
      expect(
        stocks
          .filter((t) => t.stockState === 'RECEIVING')
          .reduce((a, b) => a + b.onHandQty, 0),
      ).toBe(0);
      expect(
        await owner.inventoryTransaction.count({
          where: { warehouseId: f.w.id, type: 'PUTAWAY' },
        }),
      ).toBe(4);
    });
  },
);
