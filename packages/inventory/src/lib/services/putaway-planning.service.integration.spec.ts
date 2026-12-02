import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient, type Prisma } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { AsnArrivalService } from './asn-arrival.service';
import { ReceiptCountService } from './receipt-count.service';
import { ReceiptInspectionService } from './receipt-inspection.service';
import { ReceiptReviewService } from './receipt-review.service';
import { ReceiptStockService } from './receipt-stock.service';
import { PrismaInventoryFacade } from './prisma-inventory-facade';
import {
  PutawayPlanningService,
  PUTAWAY_QUEUE,
} from './putaway-planning.service';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { PutawayPlanningProcessor } from '../putaway-worker.module';
import { PutawayPlanningQueue } from '../putaway-planning-queue.service';
import { PutawayConfirmationService } from './putaway-confirmation.service';
import { recordReceiptSessionEvidence } from './receipt-session-evidence.fixture';
import {
  startPutawayTestDatabase,
  type PutawayTestDatabase,
} from './putaway-database.fixture';

const enabled = process.env['ORCA_DISPOSABLE_DB'] === '1';
(enabled ? describe : describe.skip)(
  'SS-1077 putaway planning with restricted PostgreSQL and Redis',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      worker: PrismaService,
      principals: IntegrationPrincipals,
      planner: PutawayPlanningService;
    let database: PutawayTestDatabase | undefined;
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
      database = await startPutawayTestDatabase();
      owner = new PrismaClient({
        datasources: { db: { url: database.ownerUrl } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: database.appUrl } },
      });
      worker = createInventoryIntegrationPrisma({
        datasources: { db: { url: database.workerUrl } },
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
    }, 90000); // Container startup and full migration replay; job deadline below stays 20s.
    afterAll(async () => {
      try {
        await Promise.all([
          app?.$disconnect(),
          worker?.$disconnect(),
          owner?.$disconnect(),
        ]);
      } finally {
        database?.stop();
      }
    });

    it('creates source-bound OPEN tasks and seller occupancy without changing physical stock/evidence', async () => {
      const w = await warehouse(),
        f = await received(w);
      const stocks = await owner.inventoryStock.findMany({
          where: { warehouseId: w.id },
        }),
        ledger = await owner.inventoryTransaction.findMany({
          where: { warehouseId: w.id },
        });
      const first = await planner.generate(f.record.id, f.tenantId);
      expect(first.status).toBe('PLANNED');
      expect(first.taskIds).toHaveLength(1);
      const task = await owner.putawayTask.findUniqueOrThrow({
        where: { id: first.taskIds[0] },
      });
      expect(task).toMatchObject({
        taskKind: 'INBOUND',
        receivingRecordId: f.record.id,
        lotId: f.record.lotId,
        fromBinId: f.fromBinId,
        toBinId: w.bins[0]?.id,
        qty: 7,
        confirmedQty: 0,
        status: 'OPEN',
        assignedToPlatformUserId: null,
        sourceStockId: null,
        sourceRefType: 'receiving_record',
        sourceRefId: f.record.id,
      });
      expect(
        await owner.binOccupancy.findFirst({ where: { binId: task.toBinId } }),
      ).toMatchObject({ tenantId: f.tenantId, warehouseId: w.id });
      expect(
        await owner.inventoryStock.findMany({ where: { warehouseId: w.id } }),
      ).toEqual(stocks);
      expect(
        await owner.inventoryTransaction.findMany({
          where: { warehouseId: w.id },
        }),
      ).toEqual(ledger);
      expect(
        await owner.receivingRecord.findUnique({ where: { id: f.record.id } }),
      ).toEqual(f.record);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: f.record.id, type: 'inbound.putaway_planned' },
        }),
      ).toBe(1);
      expect(await planner.generate(f.record.id, f.tenantId)).toEqual({
        status: 'NO_WORK',
        taskIds: [],
      });
    });
    it('prefers a matching SKU/lot position over an empty bin', async () => {
      const w = await warehouse([1000, 1000]),
        f = await received(w);
      const source = await owner.inventoryStock.findUniqueOrThrow({
        where: { id: f.stockId },
      });
      await owner.inventoryStock.create({
        data: {
          tenantId: f.tenantId,
          warehouseId: w.id,
          productId: f.product.id,
          lotId: f.record.lotId,
          binId: w.bins[1]?.id,
          positionKind: 'LOT_BIN',
          stockState: 'SELLABLE',
          onHandQty: 1,
          reservedQty: 0,
          unitWeightG: source.unitWeightG,
          unitVolumeM3: source.unitVolumeM3,
        },
      });
      const result = await planner.generate(f.record.id, f.tenantId);
      expect(
        await owner.putawayTask.findUnique({
          where: { id: result.taskIds[0] },
        }),
      ).toMatchObject({ toBinId: w.bins[1]?.id, qty: 7 });
    });
    it('splits only at actual capacity, conserves accepted units and claims both bins', async () => {
      const w = await warehouse([300, 400]),
        f = await received(w);
      const result = await planner.generate(f.record.id, f.tenantId);
      const tasks = await owner.putawayTask.findMany({
        where: { id: { in: [...result.taskIds] } },
        orderBy: { toBinId: 'asc' },
      });
      expect(tasks.map((t) => t.qty).sort()).toEqual([3, 4]);
      expect(tasks.reduce((n, t) => n + t.qty, 0)).toBe(f.record.acceptedQty);
      expect(
        await owner.binOccupancy.count({
          where: {
            warehouseId: w.id,
            binId: { in: w.bins.map((b) => b.id) },
            tenantId: f.tenantId,
          },
        }),
      ).toBe(2);
    });
    it('rolls back partial planning and persists one capacity exception, then recovers after capacity changes', async () => {
      const w = await warehouse([300, 300]),
        f = await received(w);
      expect((await planner.generate(f.record.id, f.tenantId)).status).toBe(
        'CAPACITY_REQUIRED',
      );
      expect((await planner.generate(f.record.id, f.tenantId)).status).toBe(
        'CAPACITY_REQUIRED',
      );
      expect(
        await owner.putawayTask.count({
          where: { receivingRecordId: f.record.id },
        }),
      ).toBe(0);
      expect(
        await owner.binOccupancy.count({
          where: { binId: { in: w.bins.map((b) => b.id) } },
        }),
      ).toBe(0);
      expect(
        await owner.outboxEvent.count({
          where: {
            aggregateId: f.record.id,
            type: 'inbound.putaway_capacity_required',
          },
        }),
      ).toBe(1);
      await owner.binLocation.update({
        where: { id: w.bins[0]?.id },
        data: { maxWeightG: 700, version: { increment: 1 } },
      });
      expect((await planner.generate(f.record.id, f.tenantId)).status).toBe(
        'PLANNED',
      );
    });
    it('includes open task reservations when another receipt targets the same seller bin', async () => {
      const w = await warehouse([1000]),
        f = await received(w),
        second = await received(w, 7, true, f.tenantId);
      expect((await planner.generate(f.record.id, f.tenantId)).status).toBe(
        'PLANNED',
      );
      expect(
        (await planner.generate(second.record.id, second.tenantId)).status,
      ).toBe('CAPACITY_REQUIRED');
      expect(
        await owner.putawayTask.count({
          where: { receivingRecordId: second.record.id },
        }),
      ).toBe(0);
      expect(
        await owner.inventoryStock.findUnique({
          where: { id: second.stockId },
        }),
      ).toMatchObject({ onHandQty: 7, stockState: 'RECEIVING' });
    });
    it('honors exact volume capacity including the final unit boundary', async () => {
      const w = await warehouse([1000000]),
        f = await received(w);
      await owner.binLocation.update({
        where: { id: w.bins[0]?.id },
        data: { maxVolumeM3: '0.006999', version: { increment: 1 } },
      });
      expect((await planner.generate(f.record.id, f.tenantId)).status).toBe(
        'CAPACITY_REQUIRED',
      );
      await owner.binLocation.update({
        where: { id: w.bins[0]?.id },
        data: { maxVolumeM3: '0.007', version: { increment: 1 } },
      });
      expect((await planner.generate(f.record.id, f.tenantId)).status).toBe(
        'PLANNED',
      );
    });
    it('serializes concurrent duplicate jobs without duplicate tasks or events', async () => {
      const w = await warehouse(),
        f = await received(w);
      const outcomes = await Promise.all(
        Array.from({ length: 8 }, () =>
          planner.generate(f.record.id, f.tenantId),
        ),
      );
      expect(outcomes.filter((r) => r.status === 'PLANNED')).toHaveLength(1);
      expect(
        await owner.putawayTask.count({
          where: { receivingRecordId: f.record.id },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: f.record.id, type: 'inbound.putaway_planned' },
        }),
      ).toBe(1);
    });
    it('denies exact bin-capacity reads across warehouse and actor scopes', async () => {
      const w = await warehouse();
      const seller = randomUUID();
      await owner.tenant.create({
        data: { id: seller, name: 'Capacity reviewer fixture', slug: seller },
      });
      const sellerUserId = await principals.sellerUser(seller, 'SELLER_OWNER');
      const bin = w.bins[0]!;
      const queryCapacity = (tx: Prisma.TransactionClient) => tx.$queryRaw<
        { free_weight: Prisma.Decimal }[]
      >`
        SELECT free_weight FROM public.orca_operational_bin_space(${w.id}::uuid,${bin.id}::uuid)
      `;

      const ownWarehouse = await app.withOrcaContext(
        context(w.id, 'putaway.read'),
        queryCapacity,
      );
      expect(ownWarehouse[0]?.free_weight.toNumber()).toBe(1000);
      expect(
        await app.withOrcaContext(
          context(randomUUID(), 'putaway.read'),
          queryCapacity,
        ),
      ).toEqual([]);
      expect(
        await app.withOrcaContext(
          {
            actorScope: 'TENANT',
            tenantId: seller,
            sellerUserId,
            action: 'asn.read',
          },
          queryCapacity,
        ),
      ).toEqual([]);
      expect(
        await app.withOrcaContext(context(w.id, 'putaway.read'), async (tx) => {
          await tx.$queryRaw`SELECT set_config('app.actor_scope','SYSTEM',true),
          set_config('app.system_job','inbound_putaway',true),
          set_config('app.orca_action','execution.create',true)`;
          return queryCapacity(tx);
        }),
      ).toEqual([]);
    });
    it('lets two sellers reserve the same storage bin at exact capacity', async () => {
      const w = await warehouse([1400]);
      const a = await received(w);
      const b = await received(w);
      const results = await Promise.all([
        planner.generate(a.record.id, a.tenantId),
        planner.generate(b.record.id, b.tenantId),
      ]);
      expect(results.map((result) => result.status)).toEqual([
        'PLANNED',
        'PLANNED',
      ]);
      expect(
        await owner.putawayTask.count({
          where: { toBinId: w.bins[0]?.id, status: 'OPEN' },
        }),
      ).toBe(2);
      const claims = await owner.binOccupancy.findMany({
        where: { binId: w.bins[0]?.id },
      });
      expect(claims.map((claim) => claim.tenantId).sort()).toEqual(
        [a.tenantId, b.tenantId].sort(),
      );
      const [space] = await owner.$queryRaw<
        { free_weight: Prisma.Decimal; free_volume: Prisma.Decimal }[]
      >`
        SELECT * FROM public.orca_operational_bin_space(${w.id}::uuid,${w.bins[0]?.id}::uuid)
      `;
      expect(space?.free_weight.toNumber()).toBe(0);
      expect(space?.free_volume.toNumber()).toBeCloseTo(9.986);
    });
    it('allows only one seller to reserve a bin with room for one receipt and preserves the losing receipt stock', async () => {
      const w = await warehouse([1000]),
        a = await received(w),
        b = await received(w);
      const results = await Promise.all([
        planner.generate(a.record.id, a.tenantId),
        planner.generate(b.record.id, b.tenantId),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([
        'CAPACITY_REQUIRED',
        'PLANNED',
      ]);
      const tasks = await owner.putawayTask.findMany({
        where: { warehouseId: w.id },
      });
      expect(tasks).toHaveLength(1);
      expect(
        await owner.binOccupancy.findFirst({
          where: { binId: w.bins[0]?.id },
        }),
      ).toMatchObject({ tenantId: tasks[0]?.tenantId });
      expect(
        await owner.inventoryStock.findMany({
          where: { warehouseId: w.id },
          select: { onHandQty: true, stockState: true },
        }),
      ).toEqual([
        { onHandQty: 7, stockState: 'RECEIVING' },
        { onHandQty: 7, stockState: 'RECEIVING' },
      ]);
    });
    it('does not impersonate a worker through the API login or forged tenant/record scope', async () => {
      const w = await warehouse(),
        f = await received(w);
      expect(
        await new PutawayPlanningService(app, clock).generate(
          f.record.id,
          f.tenantId,
        ),
      ).toEqual({ status: 'NO_WORK', taskIds: [] });
      expect(await planner.generate(f.record.id, randomUUID())).toEqual({
        status: 'NO_WORK',
        taskIds: [],
      });
      expect(await planner.generate(randomUUID(), f.tenantId)).toEqual({
        status: 'NO_WORK',
        taskIds: [],
      });
      expect(
        await owner.putawayTask.count({
          where: { receivingRecordId: f.record.id },
        }),
      ).toBe(0);
    });
    it('denies physical stock/evidence/role writes and unrelated events under an otherwise valid planning scope', async () => {
      const w = await warehouse(),
        f = await received(w);
      const scope = { jobId: f.record.id, tenantId: f.tenantId };
      await expect(
        worker.withSystemJobContext(
          'inbound_putaway',
          'execution.create',
          (tx) =>
            tx.inventoryStock.update({
              where: { id: f.stockId },
              data: { onHandQty: 8 },
            }),
          scope,
        ),
      ).rejects.toThrow(/42501|Putaway planning cannot/);
      await expect(
        worker.withSystemJobContext(
          'inbound_putaway',
          'execution.create',
          (tx) =>
            tx.$executeRaw`UPDATE receiving_records SET received_qty=8 WHERE id=${f.record.id}::uuid`,
          scope,
        ),
      ).rejects.toThrow(/42501|permission denied/);
      await expect(
        worker.withSystemJobContext(
          'inbound_putaway',
          'execution.create',
          (tx) =>
            tx.$executeRaw`UPDATE platform_users SET status='LOCKED' WHERE id=${staff}::uuid`,
          scope,
        ),
      ).rejects.toThrow(/42501|permission denied/);
      await expect(
        worker.withSystemJobContext(
          'inbound_putaway',
          'execution.create',
          (tx) =>
            tx.outboxEvent.createMany({
              data: [
                {
                  tenantId: f.tenantId,
                  warehouseId: w.id,
                  ownerScope: 'TENANT',
                  aggregateId: f.record.id,
                  aggregateType: 'receiving_record',
                  type: 'asn.received',
                  payload: {},
                },
              ],
            }),
          scope,
        ),
      ).rejects.toThrow(/42501|unrelated events/);
      expect(
        await owner.inventoryStock.findUnique({ where: { id: f.stockId } }),
      ).toMatchObject({ onHandQty: 7, stockState: 'RECEIVING' });
    });
    it('rejects unreviewed/unrecognized records and excludes inactive or non-storage destinations', async () => {
      const w = await warehouse(),
        pending = await received(w, 7, false);
      expect(
        await planner.generate(pending.record.id, pending.tenantId),
      ).toEqual({ status: 'NO_WORK', taskIds: [] });
      const f = await received(w);
      await owner.binLocation.update({
        where: { id: w.bins[0]?.id },
        data: { isActive: false, version: { increment: 1 } },
      });
      expect((await planner.generate(f.record.id, f.tenantId)).status).toBe(
        'CAPACITY_REQUIRED',
      );
      expect(
        await owner.putawayTask.count({ where: { warehouseId: w.id } }),
      ).toBe(0);
    });
    it('excludes recalled and quarantined lots without changing the recognized receiving balance', async () => {
      const w = await warehouse(),
        f = await received(w);
      await owner.productLot.update({
        where: { id: f.record.lotId },
        data: { status: 'RECALLED', recallReason: 'Synthetic recall' },
      });
      expect(await planner.generate(f.record.id, f.tenantId)).toEqual({
        status: 'NO_WORK',
        taskIds: [],
      });
      await owner.productLot.update({
        where: { id: f.record.lotId },
        data: { status: 'QUARANTINE' },
      });
      expect(await planner.generate(f.record.id, f.tenantId)).toEqual({
        status: 'NO_WORK',
        taskIds: [],
      });
      expect(
        await owner.inventoryStock.findUnique({ where: { id: f.stockId } }),
      ).toMatchObject({ onHandQty: 7, stockState: 'RECEIVING' });
    });
    it('enforces source quantities and task reservation capacity even for direct duplicate inserts', async () => {
      const w = await warehouse(),
        f = await received(w);
      const result = await planner.generate(f.record.id, f.tenantId),
        task = await owner.putawayTask.findUniqueOrThrow({
          where: { id: result.taskIds[0] },
        });
      await expect(
        owner.putawayTask.create({
          data: {
            ...task,
            id: randomUUID(),
            operationKey: `putaway-plan:${f.record.id}:forged`,
          },
        }),
      ).rejects.toThrow(/exceeds accepted/);
      expect(
        await owner.putawayTask.count({
          where: { receivingRecordId: f.record.id },
        }),
      ).toBe(1);
    });
    it('rolls back an occupancy claim that has no corresponding scoped OPEN task', async () => {
      const w = await warehouse(),
        f = await received(w),
        bin = w.bins[0];
      if (!bin) throw new Error('Storage fixture required');
      await expect(
        worker.withSystemJobContext(
          'inbound_putaway',
          'execution.create',
          (tx) =>
            tx.binOccupancy.createMany({
              data: [
                {
                  binId: bin.id,
                  warehouseId: w.id,
                  tenantId: f.tenantId,
                  claimedAt: clock.now(),
                },
              ],
            }),
          { jobId: f.record.id, tenantId: f.tenantId },
        ),
      ).rejects.toThrow(/physical task/);
      expect(
        await owner.binOccupancy.findFirst({ where: { binId: bin.id } }),
      ).toBeNull();
      expect(
        await owner.putawayTask.count({
          where: { receivingRecordId: f.record.id },
        }),
      ).toBe(0);
    });
    it('deduplicates mobile preparation and exposes the committed task to warehouse staff', async () => {
      const redisPort = Number(process.env['INVENTORY_TEST_REDIS_PORT']);
      if (!Number.isInteger(redisPort) || redisPort < 1 || redisPort > 65535)
        throw new Error('Explicit disposable loopback Redis port required');
      const w = await warehouse();
      const f = await received(w);
      const otherStaff = await principals.platformUser('WAREHOUSE_STAFF');
      await principals.assignWarehouse(otherStaff, w.id);
      if (!f.record.receiptId) throw new Error('Expected a linked receipt');
      const receipt = await owner.inboundReceipt.findUniqueOrThrow({
        where: { id: f.record.receiptId },
      });
      const reader = new PutawayConfirmationService(
        app,
        new PrismaInventoryFacade(app, clock),
      );
      const prefix = `putaway-mobile-test-${randomUUID()}`;
      const connection = {
        host: '127.0.0.1',
        port: redisPort,
        maxRetriesPerRequest: null,
      };
      const queue = new Queue(PUTAWAY_QUEUE, { connection, prefix });
      const events = new QueueEvents(PUTAWAY_QUEUE, { connection, prefix });
      const processor = new PutawayPlanningProcessor(planner);
      const consumer = new Worker(
        PUTAWAY_QUEUE,
        (job) => processor.process(job),
        {
          connection,
          prefix,
          autorun: false,
        },
      );
      try {
        await events.waitUntilReady();
        expect(
          await reader.waitingForAsn(
            context(w.id, 'asn.read'),
            receipt.inboundShipmentId,
          ),
        ).toEqual([
          expect.objectContaining({
            receivingRecordId: f.record.id,
            reason: 'PLANNING',
          }),
        ]);
        const producer = new PutawayPlanningQueue(queue);
        const request = {
          receivingRecordId: f.record.id,
          tenantId: f.tenantId,
        };
        expect(
          await Promise.all([
            producer.request(request, false),
            producer.request(request, false),
          ]),
        ).toEqual(['PLANNING', 'PLANNING']);
        expect(await queue.getWaitingCount()).toBe(1);
        const [job] = await queue.getWaiting();
        expect(job).toBeDefined();
        if (!job) throw new Error('Expected a queued putaway job');
        const workerRun = consumer.run();
        try {
          await expect(
            job.waitUntilFinished(events, 20000),
          ).resolves.toMatchObject({ status: 'PLANNED' });
          const tasks = await reader.list(context(w.id, 'putaway.read'));
          expect(tasks.items).toEqual([
            expect.objectContaining({ status: 'OPEN', qty: 7 }),
          ]);
          expect(
            await reader.waitingForAsn(
              context(w.id, 'asn.read'),
              receipt.inboundShipmentId,
            ),
          ).toEqual([]);
          const task = tasks.items[0];
          if (!task) throw new Error('Expected a persisted task');
          await reader.assign(
            task.id,
            {
              operationKey: randomUUID(),
              expectedVersion: task.version,
              assigneeId: otherStaff,
            },
            context(w.id, 'putaway.update', otherStaff),
          );
          const callerScope = context(w.id, 'putaway.read');
          await expect(
            app.withOrcaContext(callerScope, (tx) =>
              tx.putawayTask.findMany({
                where: { receivingRecordId: f.record.id, warehouseId: w.id },
                select: {
                  id: true,
                  qty: true,
                  status: true,
                  assignedToPlatformUserId: true,
                },
              }),
            ),
          ).resolves.toEqual([
            {
              id: task.id,
              qty: 7,
              status: 'ASSIGNED',
              assignedToPlatformUserId: otherStaff,
            },
          ]);
        } finally {
          await consumer.close();
          await workerRun;
        }
      } finally {
        await consumer.close();
        await events.close();
        await queue.obliterate({ force: true });
        await queue.close();
      }
    }, 30000);
    it('executes a real BullMQ recovery job and safely redelivers after a successful response is lost', async () => {
      const redisPort = Number(process.env['INVENTORY_TEST_REDIS_PORT']);
      if (!Number.isInteger(redisPort) || redisPort < 1 || redisPort > 65535)
        throw new Error('Explicit disposable loopback Redis port required');
      const w = await warehouse(),
        f = await received(w);
      const prefix = `putaway-test-${randomUUID()}`;
      const connection = {
        host: '127.0.0.1',
        port: redisPort,
        maxRetriesPerRequest: null,
      };
      const queue = new Queue(PUTAWAY_QUEUE, { connection, prefix }),
        processor = new PutawayPlanningProcessor(planner),
        events = new QueueEvents(PUTAWAY_QUEUE, { connection, prefix });
      let dropped = false;
      const consumer = new Worker(
        PUTAWAY_QUEUE,
        async (job) => {
          const result = await processor.process(job);
          if (!dropped) {
            dropped = true;
            throw new Error('Synthetic lost committed planning reply');
          }
          return result;
        },
        { connection, prefix },
      );
      try {
        await Promise.all([consumer.waitUntilReady(), events.waitUntilReady()]);
        const job = await queue.add(
          'plan',
          {},
          { attempts: 2, backoff: { type: 'exponential', delay: 10 } },
        );
        const result = await job.waitUntilFinished(events, 20000);
        expect(dropped).toBe(true);
        expect((await queue.getJob(job.id ?? ''))?.attemptsMade).toBe(2);
        expect(result).toMatchObject({
          planned: expect.any(Number),
          capacityRequired: expect.any(Number),
        });
        expect(
          await owner.putawayTask.count({
            where: { receivingRecordId: f.record.id },
          }),
        ).toBe(1);
        expect(
          await owner.outboxEvent.count({
            where: {
              aggregateId: f.record.id,
              type: 'inbound.putaway_planned',
            },
          }),
        ).toBe(1);
      } finally {
        await consumer.close();
        await events.close();
        await queue.obliterate({ force: true });
        await queue.close();
      }
    }, 30000);
  },
);
