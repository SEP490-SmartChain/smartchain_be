import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import type { RealtimeEventBusPort } from '@orca/shared';
import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { AsnArrivalService } from './asn-arrival.service';
import { ReceiptCountService } from './receipt-count.service';
import { ReceiptInspectionService } from './receipt-inspection.service';
import { ReceiptReviewService } from './receipt-review.service';
import { ReceiptDiscrepancyService } from './receipt-discrepancy.service';
import { ReceiptStockService } from './receipt-stock.service';
import { PrismaInventoryFacade } from './prisma-inventory-facade';
import { PutawayPlanningService } from './putaway-planning.service';
import { recordReceiptSessionEvidence } from './receipt-session-evidence.fixture';
import { BinRelocationService } from './bin-relocation.service';
import { relocationCommand } from '../domain/bin-relocation';
import { PutawayConfirmationService } from './putaway-confirmation.service';
import { putawayCommand } from '../domain/putaway-confirmation';
import { PutawayBinOverrideService } from './putaway-bin-override.service';
import { putawayBinOverrideCommand } from '../domain/putaway-bin-override';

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
          // Reservation fixtures use the database clock, independent of the
          // injected receipt clock and the time this suite is executed.
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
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
      quarantineQty = 0,
      recognize = true,
      sharedReceivingBinId?: string,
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
      await recordReceiptSessionEvidence(
        app,
        clock,
        asn.id,
        context(w.id, 'asn_evidence.create'),
      );
      await new ReceiptInspectionService(app, clock).propose(
        asn.id,
        recordId,
        {
          operationKey: randomUUID(),
          expectedVersion: 2,
          acceptedQty: qty - quarantineQty,
          quarantinedQty: quarantineQty,
          rejectedQty: 0,
          reasonCode: quarantineQty ? 'OTHER' : 'NONE',
          reason: quarantineQty ? 'Quality exception requiring quarantine' : '',
          photoIds: [],
        },
        context(w.id, 'asn_qc.create'),
      );
      if (quarantineQty)
        await new ReceiptDiscrepancyService(app, clock).report(
          asn.id,
          {
            operationKey: randomUUID(),
            expectedVersion: 3,
            inboundLineId: line.id,
            receivingRecordId: recordId,
            discrepancyType: 'OTHER',
            reason: 'Physical quality exception verified',
          },
          context(w.id, 'asn_discrepancy.create'),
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
      if (!recognize)
        return {
          tenantId,
          record: await owner.receivingRecord.findUniqueOrThrow({
            where: { id: recordId },
          }),
          product,
          stockId: undefined,
          fromBinId: undefined,
        };
      let receivingBinId = sharedReceivingBinId;
      if (!receivingBinId) {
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
        receivingBinId = bin.id;
      }
      let quarantineBinId: string | undefined;
      if (quarantineQty) {
        const zone = await owner.warehouseZone.create({
          data: {
            warehouseId: w.id,
            code: randomUUID(),
            zoneType: 'QUARANTINE',
            isActive: true,
          },
        });
        const q = await owner.binLocation.create({
          data: {
            warehouseId: w.id,
            zoneId: zone.id,
            code: randomUUID(),
            barcode: randomUUID(),
            maxWeightG: 1000000n,
            maxVolumeM3: '10',
            isActive: true,
          },
        });
        quarantineBinId = q.id;
      }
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
          binId:
            quarantineQty === qty
              ? (quarantineBinId ?? receivingBinId)
              : receivingBinId,
          ...(quarantineBinId && quarantineQty < qty
            ? { quarantineBinId }
            : {}),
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
        fromBinId: receivingBinId,
      };
    }
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('INVENTORY_TEST_OWNER_URL') } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: testUrl('INVENTORY_TEST_APP_URL') } },
      });
      worker = createInventoryIntegrationPrisma({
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

    const service = (realtime?: RealtimeEventBusPort) =>
      new PutawayConfirmationService(
        app,
        new PrismaInventoryFacade(app, clock),
        realtime,
      );
    it('shows current waiting capacity to Staff and Manager, then removes the receipt after planning', async () => {
      const w = await warehouse([100]);
      const f = await received(w);
      const [discrepancyRead] = await worker.$queryRaw<
        { allowed: boolean }[]
      >`SELECT has_table_privilege(current_user, 'public.inbound_discrepancies', 'SELECT') AS allowed`;
      expect(discrepancyRead).toEqual({ allowed: false });
      expect(await planner.generate(f.record.id, f.tenantId)).toMatchObject({
        status: 'CAPACITY_REQUIRED',
      });
      const before = await owner.inventoryTransaction.count({
        where: { warehouseId: w.id },
      });
      const staffView = await service().waiting(context(w.id, 'asn.read'));
      expect(staffView.items).toEqual([
        {
          receivingRecordId: f.record.id,
          asnCode: expect.any(String),
          sku: f.product.sku,
          productName: f.product.name,
          lotCode: expect.any(String),
          quantity: 7,
          weightG: '700',
          volumeM3: '0.007000',
          fromBinCode: expect.any(String),
          reason: 'CAPACITY_REQUIRED',
        },
      ]);
      expect(
        await service().waiting(context(w.id, 'asn.read', manager)),
      ).toEqual(staffView);
      expect(
        await owner.putawayTask.count({ where: { warehouseId: w.id } }),
      ).toBe(0);
      expect(
        await owner.inventoryTransaction.count({
          where: { warehouseId: w.id },
        }),
      ).toBe(before);
      const destination = w.bins[0];
      if (!destination) throw new Error('Storage fixture required');
      await owner.binLocation.update({
        where: { id: destination.id },
        data: { maxWeightG: 1000n },
      });
      expect(
        (await service().waiting(context(w.id, 'asn.read'))).items[0]?.reason,
      ).toBe('PLANNING');
      expect((await planner.generate(f.record.id, f.tenantId)).status).toBe(
        'PLANNED',
      );
      expect(
        (await service().waiting(context(w.id, 'asn.read'))).items,
      ).toEqual([]);
      expect(
        (await service().list(context(w.id, 'putaway.read'))).items,
      ).toHaveLength(1);
    });
    it('distinguishes approved unrecognized stock and excludes quarantined units from the waiting quantity', async () => {
      const w = await warehouse();
      const pending = await received(w, 7, true, undefined, 0, false);
      const mixed = await received(w, 7, true, undefined, 2);
      const view = await service().waiting(context(w.id, 'asn.read'));
      expect(
        view.items.find((r) => r.receivingRecordId === pending.record.id),
      ).toMatchObject({
        quantity: 7,
        reason: 'STOCK_REQUIRED',
        fromBinCode: null,
      });
      expect(
        view.items.find((r) => r.receivingRecordId === mixed.record.id),
      ).toMatchObject({
        quantity: 5,
        weightG: '500',
        volumeM3: '0.005000',
        reason: 'PLANNING',
      });
      const other = await warehouse();
      expect(
        (await service().waiting(context(other.id, 'asn.read'))).items,
      ).toEqual([]);
      await expect(
        service().waiting({
          ...context(w.id, 'asn.read'),
          tenantId: pending.tenantId,
        }),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_FORBIDDEN' });
      const ops = await principals.platformUser('OPS_DISPATCHER');
      await principals.assignWarehouse(ops, w.id);
      await expect(
        service().waiting(context(w.id, 'asn.read', ops)),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_FORBIDDEN' });
    });
    async function taskFixture(
      capacities: readonly number[] = [1000],
      verifyLabels = true,
    ) {
      const w = await warehouse(capacities);
      return planReceipt(w, await received(w), verifyLabels);
    }
    async function planReceipt(
      w: Awaited<ReturnType<typeof warehouse>>,
      f: Awaited<ReturnType<typeof received>>,
      verifyLabels = false,
    ) {
      const planned = await planner.generate(f.record.id, f.tenantId);
      expect(planned.status).toBe('PLANNED');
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
      if (verifyLabels) {
        for (const bin of w.bins) {
          if (!bin.barcode) throw new Error('Fixture bin requires a QR');
          await service().verifyLabels(
            task.id,
            task.version,
            bin.barcode,
            context(w.id, 'putaway.update', manager),
          );
        }
      }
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
    const overrides = () => new PutawayBinOverrideService(app);
    const overrideInput = (
      f: Awaited<ReturnType<typeof taskFixture>>,
      version = 1,
    ) => ({
      operationKey: randomUUID(),
      expectedVersion: version,
      toBinId: f.w.bins[1]!.id,
      reason: 'Closer safe aisle for the handling team',
    });
    it('receives and confirms two sellers in the same bins through exact weight and volume capacity', async () => {
      const w = await warehouse([1400]);
      const storage = w.bins[0]!;
      await owner.binLocation.update({
        where: { id: storage.id },
        data: { maxVolumeM3: '0.014000' },
      });
      const first = await received(w);
      expect(first.fromBinId).toBeDefined();
      const second = await received(
        w,
        7,
        true,
        undefined,
        0,
        true,
        first.fromBinId,
      );
      expect(second.fromBinId).toBe(first.fromBinId);

      const a = await planReceipt(w, first);
      await claim(a);
      const scope = context(w.id, 'inventory.update');
      const partial = { ...a.input, qty: 3 };
      await expect(
        service().confirm(a.task.id, partial, scope),
      ).resolves.toMatchObject({
        status: 'ASSIGNED',
        confirmedQty: 3,
        version: 3,
      });

      const b = await planReceipt(w, second);
      expect(b.task.toBinId).toBe(storage.id);
      await claim(b);
      await expect(
        service().confirm(b.task.id, b.input, scope),
      ).resolves.toMatchObject({
        status: 'COMPLETED',
        confirmedQty: 7,
      });
      await expect(
        service().confirm(
          a.task.id,
          {
            ...a.input,
            qty: 4,
            expectedVersion: 3,
            operationKey: randomUUID(),
          },
          scope,
        ),
      ).resolves.toMatchObject({ status: 'COMPLETED', confirmedQty: 7 });

      const positions = await owner.inventoryStock.findMany({
        where: { binId: storage.id, onHandQty: { gt: 0 } },
        select: { tenantId: true, lotId: true, onHandQty: true },
      });
      expect(positions).toHaveLength(2);
      expect(positions).toEqual(
        expect.arrayContaining([
          { tenantId: first.tenantId, lotId: first.record.lotId, onHandQty: 7 },
          {
            tenantId: second.tenantId,
            lotId: second.record.lotId,
            onHandQty: 7,
          },
        ]),
      );
      for (const item of [a, b]) {
        const effects = await owner.inventoryTransaction.findMany({
          where: { refId: item.task.id, type: 'PUTAWAY' },
          select: { tenantId: true, onHandDelta: true, binId: true },
        });
        expect(new Set(effects.map((row) => row.tenantId))).toEqual(
          new Set([item.f.tenantId]),
        );
        expect(
          effects
            .filter((row) => row.binId === storage.id)
            .reduce((total, row) => total + row.onHandDelta, 0),
        ).toBe(7);
      }
    });

    it('allows Staff putaway confirmation directly while keeping Manager label verification optional', async () => {
      const f = await taskFixture([1000, 1000], false);
      await claim(f);
      const scope = context(f.w.id, 'inventory.update');
      const target = f.w.bins[0]!;
      await expect(
        service().verifyLabels(
          f.task.id,
          2,
          target.barcode!,
          context(f.w.id, 'putaway.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_FORBIDDEN' });
      await expect(
        service().confirm(
          f.task.id,
          {
            ...f.input,
            skuScan: `ORCA:SKU:${f.f.product.id}`,
            lotScan: `ORCA:LOT:${f.task.lotId}`,
          },
          scope,
        ),
      ).resolves.toMatchObject({
        status: 'COMPLETED',
        confirmedQty: f.input.qty,
      });
    });
    it('SS-1304 retargets OPEN work with immutable Manager audit and no stock/QC effect', async () => {
      const f = await taskFixture([1000, 1000]);
      const before = await owner.inventoryStock.findMany({
        where: { warehouseId: f.w.id },
        orderBy: { id: 'asc' },
      });
      const input = overrideInput(f);
      const options = await overrides().options(
        f.task.id,
        context(f.w.id, 'putaway.update', manager),
      );
      expect(options).toEqual({
        taskId: f.task.id,
        version: 1,
        items: [{ id: input.toBinId, code: 'ST-1' }],
        moreBins: false,
      });
      const result = await overrides().overrideBin(
        f.task.id,
        input,
        context(f.w.id, 'putaway.update', manager),
      );
      expect(result).toMatchObject({
        taskId: f.task.id,
        version: 2,
        fromBinId: f.task.toBinId,
        toBinId: input.toBinId,
        reason: input.reason,
        actorId: manager,
      });
      expect(
        await owner.inventoryStock.findMany({
          where: { warehouseId: f.w.id },
          orderBy: { id: 'asc' },
        }),
      ).toEqual(before);
      expect(
        await owner.putawayTask.findUniqueOrThrow({ where: { id: f.task.id } }),
      ).toMatchObject({
        status: 'OPEN',
        confirmedQty: 0,
        assignedToPlatformUserId: null,
        toBinId: input.toBinId,
        version: 2,
      });
      expect(
        await owner.binOccupancy.findFirst({
          where: { binId: f.task.toBinId },
        }),
      ).toBeNull();
      expect(
        await owner.binOccupancy.findFirstOrThrow({
          where: { binId: input.toBinId },
        }),
      ).toMatchObject({ tenantId: f.f.tenantId });
      expect(
        await overrides().history(
          f.task.id,
          context(f.w.id, 'putaway.read', manager),
        ),
      ).toEqual([result]);
      expect(
        await overrides().overrideBin(
          f.task.id,
          input,
          context(f.w.id, 'putaway.update', manager),
        ),
      ).toEqual(result);
      expect(
        await owner.putawayBinOverride.count({ where: { taskId: f.task.id } }),
      ).toBe(1);
      await expect(
        overrides().overrideBin(
          f.task.id,
          { ...input, reason: 'Different decision' },
          context(f.w.id, 'putaway.update', manager),
        ),
      ).rejects.toThrow();
      await expect(
        app.withOrcaContext(context(f.w.id, 'putaway.update', manager), (tx) =>
          tx.putawayBinOverride.update({
            where: { id: result.id },
            data: { reason: 'Rewrite audit' },
          }),
        ),
      ).rejects.toThrow();
    });
    it('SS-1304 preserves Staff assignment; only scans of the new destination can confirm', async () => {
      const f = await taskFixture([1000, 1000]);
      await claim(f);
      const input = overrideInput(f, 2);
      await overrides().overrideBin(
        f.task.id,
        input,
        context(f.w.id, 'putaway.update', manager),
      );
      expect(
        await owner.putawayTask.findUniqueOrThrow({ where: { id: f.task.id } }),
      ).toMatchObject({
        status: 'ASSIGNED',
        assignedToPlatformUserId: staff,
        version: 3,
        confirmedQty: 0,
      });
      await expect(
        service().confirm(
          f.task.id,
          { ...f.input, expectedVersion: 3 },
          context(f.w.id, 'inventory.update'),
        ),
      ).rejects.toThrow();
      await service().confirm(
        f.task.id,
        {
          ...f.input,
          operationKey: randomUUID(),
          expectedVersion: 3,
          toBinScan: 'ST-1',
        },
        context(f.w.id, 'inventory.update'),
      );
      expect(
        await owner.inventoryStock.findMany({
          where: { warehouseId: f.w.id, stockState: 'SELLABLE' },
        }),
      ).toEqual([
        expect.objectContaining({ binId: input.toBinId, onHandQty: 7 }),
      ]);
      await expect(
        overrides().overrideBin(
          f.task.id,
          {
            ...input,
            operationKey: randomUUID(),
            expectedVersion: 4,
            toBinId: f.w.bins[0]!.id,
          },
          context(f.w.id, 'putaway.update', manager),
        ),
      ).rejects.toThrow();
      expect(
        await overrides().overrideBin(
          f.task.id,
          input,
          context(f.w.id, 'putaway.update', manager),
        ),
      ).toMatchObject({ version: 3 });
    });
    it('SS-1304 rejects Staff, unassigned Manager, mixed scope and revoked live membership', async () => {
      const f = await taskFixture([1000, 1000]),
        input = overrideInput(f);
      await expect(
        overrides().overrideBin(
          f.task.id,
          input,
          context(f.w.id, 'putaway.update'),
        ),
      ).rejects.toThrow();
      const outsider = await principals.platformUser('WAREHOUSE_MANAGER');
      await expect(
        overrides().overrideBin(
          f.task.id,
          input,
          context(f.w.id, 'putaway.update', outsider),
        ),
      ).rejects.toThrow();
      await expect(
        overrides().overrideBin(f.task.id, input, {
          ...context(f.w.id, 'putaway.update', manager),
          tenantId: f.f.tenantId,
        }),
      ).rejects.toThrow();
      await owner.platformUserWarehouse.deleteMany({
        where: { warehouseId: f.w.id, platformUserId: manager },
      });
      await expect(
        overrides().overrideBin(
          f.task.id,
          input,
          context(f.w.id, 'putaway.update', manager),
        ),
      ).rejects.toThrow();
      expect(
        await owner.putawayBinOverride.count({ where: { taskId: f.task.id } }),
      ).toBe(0);
    });
    it('retargets a mobile task only for its assigned Staff member', async () => {
      const f = await taskFixture([1000, 1000]);
      await claim(f);
      const input = overrideInput(f, 2);
      const coworker = await principals.platformUser('WAREHOUSE_STAFF');
      await principals.assignWarehouse(coworker, f.w.id);

      await expect(
        overrides().overrideMobileDestination(
          f.task.id,
          input,
          context(f.w.id, 'putaway.update', coworker),
        ),
      ).rejects.toThrow('assigned to another warehouse user');
      await expect(
        overrides().overrideMobileDestination(
          f.task.id,
          input,
          context(f.w.id, 'putaway.update', manager),
        ),
      ).rejects.toThrow('required role');
      await expect(
        overrides().overrideMobileDestination(
          f.task.id,
          input,
          context(f.w.id, 'putaway.update'),
        ),
      ).resolves.toMatchObject({
        actorId: staff,
        toBinId: input.toBinId,
        version: 3,
      });
      expect(
        await owner.putawayBinOverride.count({ where: { taskId: f.task.id } }),
      ).toBe(1);
    });
    it.each([
      'weight',
      'volume',
      'inactive',
      'foreignWarehouse',
      'otherSeller',
      'sameDestination',
      'source',
      'stale',
    ] as const)(
      'SS-1304 rejects %s and rolls back proof/holds/stock',
      async (kind) => {
        const f = await taskFixture([1000, 1000]),
          input = overrideInput(f),
          target = f.w.bins[1]!;
        if (kind === 'weight')
          await owner.binLocation.update({
            where: { id: target.id },
            data: { maxWeightG: 699n },
          });
        if (kind === 'volume')
          await owner.binLocation.update({
            where: { id: target.id },
            data: { maxVolumeM3: '0.006999' },
          });
        if (kind === 'inactive')
          await owner.binLocation.update({
            where: { id: target.id },
            data: { isActive: false },
          });
        if (kind === 'foreignWarehouse')
          input.toBinId = (await warehouse()).bins[0]!.id;
        if (kind === 'otherSeller') {
          const other = await received(f.w, 1);
          await planner.generate(other.record.id, other.tenantId);
        }
        if (kind === 'sameDestination') input.toBinId = f.task.toBinId;
        if (kind === 'source') input.toBinId = f.task.fromBinId!;
        if (kind === 'stale') input.expectedVersion = 2;
        const override = overrides().overrideBin(
          f.task.id,
          input,
          context(f.w.id, 'putaway.update', manager),
        );
        if (kind === 'sameDestination') {
          await expect(override).rejects.toMatchObject({
            code: 'INBOUND.PUTAWAY_CONFLICT',
            message:
              'Reload the task with units remaining and choose a different destination.',
          });
        } else {
          await expect(override).rejects.toThrow();
        }
        expect(
          await owner.putawayBinOverride.count({
            where: { taskId: f.task.id },
          }),
        ).toBe(0);
        expect(
          await owner.putawayTask.findUniqueOrThrow({
            where: { id: f.task.id },
          }),
        ).toMatchObject({ toBinId: f.task.toBinId, version: 1 });
        expect(
          await owner.inventoryTransaction.count({
            where: { refId: f.task.id },
          }),
        ).toBe(0);
      },
    );
    it('SS-1304 no direct destination write or orphan proof can commit without the guarded transition', async () => {
      const f = await taskFixture([1000, 1000]),
        input = overrideInput(f),
        cmd = putawayBinOverrideCommand(f.task.id, manager, input);
      const ctx = context(f.w.id, 'putaway.update', manager);
      await expect(
        app.withOrcaContext(ctx, (tx) =>
          tx.putawayTask.update({
            where: { id: f.task.id },
            data: { toBinId: input.toBinId, version: 2 },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        app.withOrcaContext(ctx, (tx) =>
          tx.putawayBinOverride.create({
            data: {
              taskId: f.task.id,
              tenantId: f.f.tenantId,
              warehouseId: f.w.id,
              actorId: manager,
              fromBinId: f.task.toBinId,
              toBinId: input.toBinId,
              fromBinCode: 'ST-0',
              toBinCode: 'ST-1',
              expectedVersion: 1,
              reason: input.reason,
              operationKey: cmd.key,
              requestHash: cmd.hash,
            },
          }),
        ),
      ).rejects.toThrow();
      expect(
        await owner.putawayBinOverride.count({ where: { taskId: f.task.id } }),
      ).toBe(0);
    });
    it('SS-1304 concurrent exact retries commit one audit and one capacity claim', async () => {
      const f = await taskFixture([1000, 1000]),
        input = overrideInput(f),
        ctx = context(f.w.id, 'putaway.update', manager);
      const results = await Promise.all([
        overrides().overrideBin(f.task.id, input, ctx),
        overrides().overrideBin(f.task.id, input, ctx),
      ]);
      expect(results[0]).toEqual(results[1]);
      expect(
        await owner.putawayBinOverride.count({ where: { taskId: f.task.id } }),
      ).toBe(1);
    });
    it('SS-1304 two concurrent tasks cannot reserve the last capacity slot twice', async () => {
      const first = await taskFixture([1000, 1000, 1000]);
      const secondReceipt = await received(first.w, 7, true, first.f.tenantId);
      const secondPlan = await planner.generate(
        secondReceipt.record.id,
        first.f.tenantId,
      );
      const target = first.w.bins[2]!.id,
        ctx = context(first.w.id, 'putaway.update', manager);
      const results = await Promise.allSettled(
        [first.task.id, secondPlan.taskIds[0]!].map((taskId) =>
          overrides().overrideBin(
            taskId,
            {
              operationKey: randomUUID(),
              expectedVersion: 1,
              toBinId: target,
              reason: 'Concurrent safe aisle reservation',
            },
            ctx,
          ),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(
        await owner.putawayTask.aggregate({
          where: { warehouseId: first.w.id, toBinId: target },
          _sum: { qty: true },
        }),
      ).toMatchObject({ _sum: { qty: 7 } });
      expect(
        await owner.putawayBinOverride.count({
          where: { warehouseId: first.w.id },
        }),
      ).toBe(1);
    });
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
    it('accepts the task product barcode and rejects unrelated product codes from a phone scan', async () => {
      const f = await taskFixture();
      const barcode = '8930000000123';
      await owner.product.update({
        where: { id: f.f.product.id },
        data: { barcode },
      });
      await claim(f);
      const scope = context(f.w.id, 'inventory.update');
      await expect(
        service().confirm(
          f.task.id,
          { ...f.input, skuScan: '8930000000000' },
          scope,
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
      await expect(
        service().confirm(f.task.id, { ...f.input, skuScan: barcode }, scope),
      ).resolves.toMatchObject({
        status: 'COMPLETED',
        confirmedQty: f.input.qty,
      });
    });
    it('confirms the assigned quantity at the actual storage bin without inventing other scans', async () => {
      const f = await taskFixture();
      await claim(f);
      const scope = context(f.w.id, 'inventory.update');
      const input = {
        operationKey: f.input.operationKey,
        expectedVersion: f.input.expectedVersion,
        toBinScan: f.input.toBinScan,
      };
      await expect(
        service().confirm(
          f.task.id,
          { ...input, skuScan: f.input.skuScan },
          scope,
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_INVALID' });
      await expect(
        service().confirm(
          f.task.id,
          { ...input, toBinScan: f.input.fromBinScan },
          scope,
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
      expect(
        await owner.putawayAction.count({
          where: { taskId: f.task.id, kind: 'CONFIRM' },
        }),
      ).toBe(0);
      const result = await service().confirm(f.task.id, input, scope);
      expect(result).toMatchObject({
        status: 'COMPLETED',
        confirmedQty: f.input.qty,
      });
      await expect(service().confirm(f.task.id, input, scope)).resolves.toEqual(
        result,
      );
      expect(
        await owner.putawayAction.findFirstOrThrow({
          where: { taskId: f.task.id, kind: 'CONFIRM' },
        }),
      ).toMatchObject({
        qty: f.input.qty,
        toBinScan: input.toBinScan,
        fromBinScan: null,
        skuScan: null,
        lotScan: null,
      });
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.task.id, type: 'PUTAWAY' },
        }),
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
    it('keeps the unplaced balance and records each actual bin once', async () => {
      const f = await taskFixture([1000, 400, 300]);
      await claim(f);
      const emitDomainSignal = jest.fn().mockResolvedValue(undefined);
      const subject = service({
        emitDomainSignal,
        publishMessage: jest.fn(),
        publishWakeup: jest.fn(),
        subscribeChannels: jest.fn(),
        subscribeWakeup: jest.fn(),
      });
      const scope = context(f.w.id, 'inventory.update');
      const first = {
        ...f.input,
        qty: 4,
        toBinScan: 'ST-1',
        reason: 'Suggested shelf temporarily obstructed',
      };
      const bins = await subject.placementOptions(f.task.id, scope);
      expect(bins.suggestedBinBarcode).toBe(f.w.bins[0]!.barcode);
      expect(bins.items).toEqual([
        { code: 'ST-0', barcode: f.w.bins[0]!.barcode, maxQty: 7 },
        { code: 'ST-1', barcode: f.w.bins[1]!.barcode, maxQty: 4 },
        { code: 'ST-2', barcode: f.w.bins[2]!.barcode, maxQty: 3 },
      ]);
      await expect(
        subject.confirm(f.task.id, { ...first, qty: 5 }, scope),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
      await expect(
        subject.confirm(f.task.id, { ...first, qty: 8 }, scope),
      ).rejects.toMatchObject({ code: 'INBOUND.PUTAWAY_CONFLICT' });
      const progress = await subject.confirm(f.task.id, first, scope);
      expect(progress).toMatchObject({
        status: 'ASSIGNED',
        confirmedQty: 4,
        version: 3,
      });
      expect(emitDomainSignal).not.toHaveBeenCalled();
      expect(
        await owner.inventoryStock.findMany({
          where: { warehouseId: f.w.id, stockState: 'RECEIVING' },
          select: { onHandQty: true },
        }),
      ).toEqual([{ onHandQty: 3 }]);
      const header = await owner.inboundReceipt.findUniqueOrThrow({
        where: { id: f.f.record.receiptId ?? '' },
      });
      expect(header.status).toBe('APPROVED');
      const managerScope = context(f.w.id, 'putaway.update', manager);
      const remainderBin = f.w.bins[2]!;
      const choices = await overrides().options(f.task.id, managerScope);
      expect(choices.items).toEqual([{ id: remainderBin.id, code: 'ST-2' }]);
      await expect(
        overrides().overrideBin(
          f.task.id,
          { ...overrideInput(f, 3), toBinId: remainderBin.id },
          managerScope,
        ),
      ).resolves.toMatchObject({ toBinId: remainderBin.id, version: 4 });
      expect(
        await owner.putawayTask.findUniqueOrThrow({ where: { id: f.task.id } }),
      ).toMatchObject({ status: 'ASSIGNED', confirmedQty: 4 });
      expect(
        await subject.confirm(
          f.task.id,
          {
            ...f.input,
            operationKey: randomUUID(),
            expectedVersion: 4,
            toBinScan: 'ST-2',
            qty: 3,
          },
          scope,
        ),
      ).toMatchObject({ status: 'COMPLETED', confirmedQty: 7, version: 5 });
      expect(await subject.confirm(f.task.id, first, scope)).toEqual(progress);
      expect(emitDomainSignal).toHaveBeenCalledTimes(1);
      expect(emitDomainSignal).toHaveBeenCalledWith(
        expect.objectContaining({
          topic: 'putaway.completed',
          payload: expect.objectContaining({
            taskId: f.task.id,
            confirmedQty: 7,
          }),
        }),
      );
      expect(
        await owner.inboundReceipt.findUniqueOrThrow({
          where: { id: header.id },
        }),
      ).toMatchObject({ status: 'COMPLETED' });
      expect(
        await owner.inventoryTransaction.count({
          where: { warehouseId: f.w.id, type: 'PUTAWAY', refId: f.task.id },
        }),
      ).toBe(4);
      expect(
        await subject.placementHistory(
          f.task.id,
          context(f.w.id, 'putaway.read', manager),
        ),
      ).toMatchObject([
        { binCode: 'ST-2', qty: 3, actorId: staff, reason: null },
        { binCode: 'ST-1', qty: 4, actorId: staff, reason: first.reason },
      ]);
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
      const f = await taskFixture([400, 400], false),
        tasks = await owner.putawayTask.findMany({
          where: { receivingRecordId: f.f.record.id },
          include: { orcaToBin: true },
          orderBy: { qty: 'desc' },
        });
      expect(tasks.map((t) => t.qty)).toEqual([4, 3]);
      const header = await owner.inboundReceipt.findUniqueOrThrow({
        where: { id: f.f.record.receiptId ?? '' },
      });
      let remaining = 7;
      for (const t of tasks) {
        const barcode = t.orcaToBin.barcode;
        if (!barcode) throw new Error('Fixture bin requires a QR');
        await service().verifyLabels(
          t.id,
          t.version,
          barcode,
          context(f.w.id, 'putaway.update', manager),
        );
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
        remaining -= t.qty;
        expect(
          await owner.inboundShipment.findUniqueOrThrow({
            where: { id: header.inboundShipmentId },
          }),
        ).toMatchObject({
          status: remaining ? 'READY_FOR_PUTAWAY' : 'COMPLETED',
        });
      }
      expect(
        await owner.inboundReceipt.findUniqueOrThrow({
          where: { id: header.id },
        }),
      ).toMatchObject({
        status: 'COMPLETED',
        completedAt: expect.any(Date),
        version: header.version + 1,
      });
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

    it('closes receiving when all quarantined goods have been placed safely', async () => {
      const w = await warehouse();
      const f = await received(w, 7, true, undefined, 7);
      const header = await owner.inboundReceipt.findUniqueOrThrow({
        where: { id: f.record.receiptId ?? '' },
      });
      expect(header.status).toBe('COMPLETED');
      expect(
        await owner.inboundShipment.findUniqueOrThrow({
          where: { id: header.inboundShipmentId },
        }),
      ).toMatchObject({ status: 'COMPLETED' });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stockId },
        }),
      ).toMatchObject({
        stockState: 'QUARANTINE',
        onHandQty: 7,
      });
    });

    const relocation = () =>
      new BinRelocationService(app, new PrismaInventoryFacade(app, clock));
    async function relocationFixture() {
      const f = await taskFixture([1000, 1000]);
      await claim(f);
      await service().confirm(
        f.task.id,
        f.input,
        context(f.w.id, 'inventory.update'),
      );
      const source = await owner.inventoryStock.findFirstOrThrow({
          where: { warehouseId: f.w.id, stockState: 'SELLABLE' },
        }),
        target = f.w.bins.find((b) => b.id !== source.binId);
      if (!target) throw new Error('Different storage target required');
      const input = {
        ...f.input,
        operationKey: randomUUID(),
        expectedVersion: source.version,
        fromBinScan: f.input.toBinScan,
        toBinId: target.id,
        toBinScan: target.code,
        qty: 3,
        reason: 'Move goods to another storage position',
      };
      return { f, source, target, input };
    }
    it.each(['staff', 'manager'])(
      'UC-44 %s relocates the same Seller/lot/state with paired movements',
      async (role) => {
        const f = await relocationFixture(),
          actor = role === 'staff' ? staff : manager;
        const result = await relocation().relocate(
          f.source.id,
          f.input,
          context(f.f.w.id, 'putaway.create', actor),
        );
        expect(result).toMatchObject({
          sourceStockId: f.source.id,
          toBinId: f.target.id,
          qty: 3,
          stockState: 'SELLABLE',
          sourceVersion: f.source.version + 1,
        });
        const rows = await owner.inventoryTransaction.findMany({
          where: { refId: f.source.id, type: 'RELOCATE' },
          orderBy: { onHandDelta: 'asc' },
        });
        expect(rows.map((x) => x.onHandDelta)).toEqual([-3, 3]);
        expect(
          rows.every(
            (x) =>
              x.actorPlatformUserId === actor &&
              x.tenantId === f.source.tenantId &&
              x.lotId === f.source.lotId,
          ),
        ).toBe(true);
        const positions = await relocation().positions(
          context(f.f.w.id, 'putaway.read', actor),
        );
        expect(positions.items.map((x) => x.availableQty).sort()).toEqual([
          3, 4,
        ]);
        expect(
          positions.items.every(
            (x) =>
              !('tenantId' in x) &&
              !('declaredValue' in x) &&
              !('reservedQty' in x),
          ),
        ).toBe(true);
      },
    );
    it('UC-44 exact lost committed result replays; changed intent or new stale operation does not move twice', async () => {
      const f = await relocationFixture(),
        ctx = context(f.f.w.id, 'putaway.create');
      const result = await relocation().relocate(f.source.id, f.input, ctx);
      expect(await relocation().relocate(f.source.id, f.input, ctx)).toEqual(
        result,
      );
      for (const changes of [
        { qty: 2 },
        { reason: 'Changed reason' },
        { operationKey: randomUUID() },
      ])
        await expect(
          relocation().relocate(f.source.id, { ...f.input, ...changes }, ctx),
        ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_CONFLICT' });
      expect(
        await owner.relocationProof.count({
          where: { sourceStockId: f.source.id },
        }),
      ).toBe(1);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.source.id, type: 'RELOCATE' },
        }),
      ).toBe(2);
    });
    it.each(['fromBinScan', 'toBinScan', 'skuScan', 'lotScan'] as const)(
      'UC-44 incorrect %s rolls back proof/stock/ledger',
      async (field) => {
        const f = await relocationFixture();
        await expect(
          relocation().relocate(
            f.source.id,
            { ...f.input, [field]: 'WRONG' },
            context(f.f.w.id, 'putaway.create'),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_CONFLICT' });
        expect(
          await owner.relocationProof.count({
            where: { sourceStockId: f.source.id },
          }),
        ).toBe(0);
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: f.source.id },
            })
          ).onHandQty,
        ).toBe(7);
      },
    );
    it('UC-44 excessive/reserved source quantity is refused', async () => {
      const f = await relocationFixture();
      await expect(
        relocation().relocate(
          f.source.id,
          { ...f.input, qty: 8 },
          context(f.f.w.id, 'putaway.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_CONFLICT' });
      await owner.inventoryStock.update({
        where: { id: f.source.id },
        data: { reservedQty: 5 },
      });
      await expect(
        relocation().relocate(
          f.source.id,
          f.input,
          context(f.f.w.id, 'putaway.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_CONFLICT' });
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.source.id, type: 'RELOCATE' },
        }),
      ).toBe(0);
    });
    it('UC-44 rejects same-bin and inter-warehouse targets', async () => {
      const f = await relocationFixture(),
        other = await warehouse();
      for (const toBinId of [f.source.binId ?? '', other.bins[0]?.id ?? ''])
        await expect(
          relocation().relocate(
            f.source.id,
            { ...f.input, toBinId },
            context(f.f.w.id, 'putaway.create'),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_CONFLICT' });
    });
    it('UC-44 changed capacity rolls back both physical movements and scan proof', async () => {
      const f = await relocationFixture();
      await owner.binLocation.update({
        where: { id: f.target.id },
        data: { maxWeightG: 200n },
      });
      await expect(
        relocation().relocate(
          f.source.id,
          f.input,
          context(f.f.w.id, 'putaway.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_CONFLICT' });
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.source.id },
          })
        ).onHandQty,
      ).toBe(7);
      expect(
        await owner.relocationProof.count({
          where: { sourceStockId: f.source.id },
        }),
      ).toBe(0);
    });
    it('UC-44 two concurrent intents cannot spend the same stock revision', async () => {
      const f = await relocationFixture(),
        results = await Promise.allSettled(
          [f.input, { ...f.input, operationKey: randomUUID() }].map((input) =>
            relocation().relocate(
              f.source.id,
              input,
              context(f.f.w.id, 'putaway.create'),
            ),
          ),
        );
      expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.source.id },
          })
        ).onHandQty,
      ).toBe(4);
    });
    it('UC-44 proof without P3 effects cannot commit and existing proof cannot change', async () => {
      const f = await relocationFixture(),
        c = relocationCommand(f.source.id, staff, f.input);
      await expect(
        app.withOrcaContext(context(f.f.w.id, 'inventory.update'), (tx) =>
          tx.relocationProof.create({
            data: {
              tenantId: f.source.tenantId,
              warehouseId: f.f.w.id,
              sourceStockId: f.source.id,
              toBinId: f.target.id,
              actorId: staff,
              expectedVersion: f.source.version,
              operationKey: c.key,
              requestHash: c.hash,
              fromBinScan: f.input.fromBinScan,
              toBinScan: f.input.toBinScan,
              skuScan: f.input.skuScan,
              lotScan: f.input.lotScan,
              qty: 3,
              reason: f.input.reason,
              stockState: 'SELLABLE',
            },
          }),
        ),
      ).rejects.toBeDefined();
      const result = await relocation().relocate(
        f.source.id,
        f.input,
        context(f.f.w.id, 'putaway.create'),
      );
      await expect(
        owner.relocationProof.update({
          where: { id: result.id },
          data: { qty: 1 },
        }),
      ).rejects.toBeDefined();
      await expect(
        owner.relocationProof.delete({ where: { id: result.id } }),
      ).rejects.toBeDefined();
    });
    it('UC-44 proof cannot commit when P3 physically moves to a different destination', async () => {
      const f = await relocationFixture(),
        command = relocationCommand(f.source.id, staff, f.input),
        otherBin = await owner.binLocation.create({
          data: {
            warehouseId: f.f.w.id,
            zoneId: f.target.zoneId,
            code: 'WRONG-PHYSICAL-DESTINATION',
            barcode: randomUUID(),
            isActive: true,
            maxWeightG: 1000n,
            maxVolumeM3: '10',
          },
        }),
        ctx = context(f.f.w.id, 'inventory.update');
      const facade = new PrismaInventoryFacade(app, clock);
      await expect(
        facade.transaction(ctx, async (tx) => {
          await tx.relocationProof.create({
            data: {
              tenantId: f.source.tenantId,
              warehouseId: f.f.w.id,
              sourceStockId: f.source.id,
              toBinId: f.target.id,
              actorId: staff,
              expectedVersion: f.source.version,
              operationKey: command.key,
              requestHash: command.hash,
              fromBinScan: f.input.fromBinScan,
              toBinScan: f.input.toBinScan,
              skuScan: f.input.skuScan,
              lotScan: f.input.lotScan,
              qty: f.input.qty,
              reason: f.input.reason,
              stockState: 'SELLABLE',
            },
          });
          await facade.move(
            {
              tenantId: f.source.tenantId,
              warehouseId: f.f.w.id,
              stockId: f.source.id,
              toBinId: otherBin.id,
              qty: f.input.qty,
              operationKey: command.key,
            },
            ctx,
            tx,
          );
        }),
      ).rejects.toBeDefined();
      expect(
        await owner.relocationProof.count({
          where: { operationKey: command.key },
        }),
      ).toBe(0);
      expect(
        await owner.inventoryTransaction.count({
          where: { operationKey: { startsWith: command.key } },
        }),
      ).toBe(0);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.source.id },
          })
        ).onHandQty,
      ).toBe(7);
    });
    it('UC-44 rejects other roles, mixed tenant scope, revoked assignment and wrong action', async () => {
      const f = await relocationFixture(),
        ops = await principals.platformUser('OPS_DISPATCHER');
      await principals.assignWarehouse(ops, f.f.w.id);
      await expect(
        relocation().relocate(
          f.source.id,
          f.input,
          context(f.f.w.id, 'putaway.create', ops),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_FORBIDDEN' });
      await expect(
        relocation().relocate(f.source.id, f.input, {
          ...context(f.f.w.id, 'putaway.create'),
          tenantId: f.source.tenantId,
        }),
      ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_FORBIDDEN' });
      await expect(
        relocation().relocate(
          f.source.id,
          f.input,
          context(f.f.w.id, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_FORBIDDEN' });
      await owner.platformUserWarehouse.updateMany({
        where: {
          warehouseId: f.f.w.id,
          platformUserId: staff,
          revokedAt: null,
        },
        data: { revokedAt: clock.now() },
      });
      await expect(
        relocation().relocate(
          f.source.id,
          f.input,
          context(f.f.w.id, 'putaway.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_FORBIDDEN' });
    });

    it('UC-44 excludes another Seller bin claimed by a genuine pending inbound task', async () => {
      const f = await relocationFixture(),
        other = await received(f.f.w);
      const planned = await planner.generate(other.record.id, other.tenantId);
      const task = await owner.putawayTask.findUniqueOrThrow({
        where: { id: planned.taskIds[0] },
      });
      expect(task.toBinId).toBe(f.target.id);
      expect(
        (
          await relocation().destinations(
            f.source.id,
            context(f.f.w.id, 'putaway.read'),
          )
        ).bins.some((b) => b.id === f.target.id),
      ).toBe(false);
      await expect(
        relocation().relocate(
          f.source.id,
          f.input,
          context(f.f.w.id, 'putaway.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_CONFLICT' });
    });
    it('UC-44 reserves incoming putaway capacity even while the destination has no physical stock', async () => {
      const f = await relocationFixture(),
        next = await received(f.f.w, 7, true, f.source.tenantId),
        planned = await planner.generate(next.record.id, next.tenantId);
      const task = await owner.putawayTask.findUniqueOrThrow({
        where: { id: planned.taskIds[0] },
      });
      expect(task.toBinId).toBe(f.target.id);
      expect(task.qty).toBe(7);
      expect(
        await owner.inventoryStock.count({
          where: { binId: f.target.id, onHandQty: { gt: 0 } },
        }),
      ).toBe(0);
      await expect(
        relocation().relocate(
          f.source.id,
          { ...f.input, qty: 4 },
          context(f.f.w.id, 'putaway.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_CONFLICT' });
      expect(
        await owner.relocationProof.count({
          where: { sourceStockId: f.source.id },
        }),
      ).toBe(0);
    });

    it('UC-44 physically quarantined goods can move only between quarantine bins and never become SELLABLE', async () => {
      const w = await warehouse(),
        f = await received(w, 7, true, undefined, 7),
        source = await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stockId },
        }),
        from = await owner.binLocation.findUniqueOrThrow({
          where: { id: source.binId ?? '' },
        }),
        lot = await owner.productLot.findUniqueOrThrow({
          where: { id: source.lotId ?? '' },
        });
      expect(source.stockState).toBe('QUARANTINE');
      const zone = await owner.warehouseZone.create({
          data: {
            warehouseId: w.id,
            code: randomUUID(),
            zoneType: 'QUARANTINE',
            isActive: true,
          },
        }),
        target = await owner.binLocation.create({
          data: {
            warehouseId: w.id,
            zoneId: zone.id,
            code: 'QUAR-TARGET',
            barcode: randomUUID(),
            isActive: true,
            maxWeightG: 1000n,
            maxVolumeM3: '10',
          },
        });
      const input = {
        operationKey: randomUUID(),
        expectedVersion: source.version,
        fromBinScan: from.code,
        toBinId: target.id,
        toBinScan: target.code,
        skuScan: f.product.sku,
        lotScan: lot.lotCode,
        qty: 3,
        reason: 'Move quarantine goods within quarantine area',
      };
      await expect(
        relocation().relocate(
          source.id,
          {
            ...input,
            toBinId: w.bins[0]?.id ?? '',
            toBinScan: w.bins[0]?.code ?? '',
          },
          context(w.id, 'putaway.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.RELOCATION_CONFLICT' });
      expect(
        await relocation().relocate(
          source.id,
          input,
          context(w.id, 'putaway.create'),
        ),
      ).toMatchObject({ qty: 3, stockState: 'QUARANTINE' });
      const rows = await owner.inventoryStock.findMany({
        where: { warehouseId: w.id },
      });
      expect(rows.map((x) => x.stockState)).toEqual([
        'QUARANTINE',
        'QUARANTINE',
      ]);
      expect(rows.reduce((a, b) => a + b.onHandQty, 0)).toBe(7);
    });
  },
);
