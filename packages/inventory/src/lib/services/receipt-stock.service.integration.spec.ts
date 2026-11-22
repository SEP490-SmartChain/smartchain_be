import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { InventoryClock } from '../adapters/inventory-clock';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { AsnArrivalService } from './asn-arrival.service';
import { ReceiptEvidenceService } from './receipt-evidence.service';
import { ReceiptCountService } from './receipt-count.service';
import { ReceiptInspectionService } from './receipt-inspection.service';
import { ReceiptDiscrepancyService } from './receipt-discrepancy.service';
import { ReceiptReviewService } from './receipt-review.service';
import { ReceiptStockService } from './receipt-stock.service';
import { PrismaInventoryFacade } from './prisma-inventory-facade';
import type { ReceiptReviewInput } from '../domain/receipt-review';
import type { ReceiptInspectionInput } from '../domain/receipt-inspection';

function testUrl(name: string) {
  const value = process.env[name];
  if (!value || process.env['ORCA_DISPOSABLE_DB'] !== '1')
    throw new Error('Explicit disposable database required');
  const url = new URL(value);
  if (
    !url.pathname.endsWith('_test') ||
    !['localhost', '127.0.0.1'].includes(url.hostname)
  )
    throw new Error('Only loopback *_test databases');
  return value;
}
const enabled = Boolean(
  process.env['INVENTORY_TEST_OWNER_URL'] &&
    process.env['INVENTORY_TEST_APP_URL'],
);
(enabled ? describe : describe.skip)(
  'SS-1072 stock posting with real restricted PostgreSQL',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      counts: ReceiptCountService,
      evidence: ReceiptEvidenceService,
      arrival: AsnArrivalService,
      inspections: ReceiptInspectionService,
      discrepancies: ReceiptDiscrepancyService,
      reviews: ReceiptReviewService,
      stock: ReceiptStockService,
      principals: IntegrationPrincipals;
    let staff: string, manager: string, seller: string, otherStaff: string;
    const tenantId = randomUUID(),
      warehouseId = randomUUID(),
      otherWarehouse = randomUUID(),
      productId = randomUUID(),
      expiryProduct = randomUUID();
    const now = new Date('2026-10-11T08:00:00Z');
    const clock: InventoryClock = { now: () => now };
    const context = (
      actor = staff,
      warehouse = warehouseId,
      action: OrcaRlsContext['action'] = 'asn_evidence.create',
    ): OrcaRlsContext => ({
      actorScope: 'PLATFORM',
      platformUserId: actor,
      warehouseId: warehouse,
      action,
    });
    const input = (): ReceiptInspectionInput => ({
      operationKey: randomUUID(),
      expectedVersion: 2,
      acceptedQty: 7,
      quarantinedQty: 0,
      rejectedQty: 0,
      reasonCode: 'NONE',
      reason: '',
      photoIds: [],
    });
    async function fixture(
      shortLife = false,
      receivedQty = 7,
      lotQuantities = [receivedQty],
    ) {
      const asn = await owner.inboundShipment.create({
        data: {
          tenantId,
          warehouseId,
          asnCode: `PHOTO-${randomUUID()}`,
          status: 'SUBMITTED',
          submittedAt: now,
          cartonLabelRefs: [],
          createdByUserId: seller,
        },
      });
      const line = await owner.inboundLine.create({
        data: {
          tenantId,
          warehouseId,
          inboundShipmentId: asn.id,
          productId: shortLife ? expiryProduct : productId,
          lineNo: 1,
          declaredQty: 10,
        },
      });
      const checked = await arrival.checkIn(
        asn.id,
        1,
        context(staff, warehouseId, 'asn_arrival.create'),
      );
      const receiptMedia = await evidence.presign(
        asn.id,
        null,
        {
          operationKey: randomUUID(),
          expectedRound: 1,
          contentType: 'image/png',
          fileSizeBytes: 68,
          sha256: 'a'.repeat(64),
        },
        context(staff, warehouseId, 'asn_evidence.create'),
      );
      await evidence.confirm(
        asn.id,
        null,
        receiptMedia.evidence.id,
        context(staff, warehouseId, 'asn_evidence.update'),
      );
      const counted = await counts.record(
        asn.id,
        {
          operationKey: randomUUID(),
          expectedVersion: 1,
          inboundLineId: line.id,
          receivedQty,
          lots:
            receivedQty > 0
              ? lotQuantities.map((qty) => ({
                  lotCode: `QC-${randomUUID()}`,
                  receivedQty: qty,
                  ...(shortLife
                    ? {
                        manufacturedOn: '2026-07-08',
                        expiresOn: '2026-10-16',
                      }
                    : {}),
                }))
              : [],
        },
        context(staff, warehouseId, 'asn_count.create'),
      );
      const lot = counted.lots[0];
      return {
        asnId: asn.id,
        recordId: lot?.recordId,
        lots: counted.lots,
        lineId: line.id,
        receiptId: checked.receiptId,
      };
    }
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('INVENTORY_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: testUrl('INVENTORY_TEST_APP_URL') } },
      });
      const [role] = await app.$queryRaw<
        { rolsuper: boolean; rolbypassrls: boolean }[]
      >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
      expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
      principals = new IntegrationPrincipals(owner);
      await owner.tenant.create({
        data: {
          id: tenantId,
          name: 'Physical count fixture',
          slug: `count-${tenantId}`,
        },
      });
      seller = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      staff = await principals.platformUser('WAREHOUSE_STAFF');
      otherStaff = await principals.platformUser('WAREHOUSE_STAFF');
      manager = await principals.platformUser('WAREHOUSE_MANAGER');
      await owner.warehouse.createMany({
        data: [warehouseId, otherWarehouse].map((id) => ({
          id,
          code: `COUNT-${id}`,
          name: 'Physical count warehouse',
          address: 'Test street',
          provinceCode: '01',
          wardCode: '001',
          latitude: 21,
          longitude: 105,
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          dailyCapacity: 1000,
        })),
      });
      await principals.assignWarehouse(staff, warehouseId);
      await principals.assignWarehouse(manager, warehouseId);
      await principals.assignWarehouse(otherStaff, warehouseId);
      for (const id of [productId, expiryProduct])
        await owner.product.create({
          data: {
            id,
            tenantId,
            sku: `COUNT-${id}`,
            name: 'Count SKU',
            weightG: 100,
            lengthCm: '10',
            widthCm: '10',
            heightCm: '10',
            declaredValue: '10000',
            trackExpiry: id === expiryProduct,
            shelfLifeDays: id === expiryProduct ? 100 : null,
            minInboundShelfLifePct: 50,
          },
        });
      counts = new ReceiptCountService(app, clock);
      evidence = new ReceiptEvidenceService(
        app,
        {
          signUpload: async () => ({
            method: 'PUT' as const,
            uploadUrl: 'https://storage.example.test/receipt',
            expiresInSeconds: 900,
            headers: {},
          }),
          verify: async () => undefined,
          signDownload: async () => ({
            downloadUrl: 'https://storage.example.test/receipt',
            expiresInSeconds: 300,
          }),
        },
        { consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }) },
        clock,
      );
      arrival = new AsnArrivalService(app, clock);
      inspections = new ReceiptInspectionService(app, clock);
      discrepancies = new ReceiptDiscrepancyService(app, clock);
      reviews = new ReceiptReviewService(app, clock);
      stock = new ReceiptStockService(
        app,
        new PrismaInventoryFacade(app, clock),
      );
    });

    // Immutable proposals are retained in this explicit disposable database. Dispose the
    // whole test database after the suite; do not disable audit triggers for cleanup.
    afterAll(async () => {
      await app?.$disconnect();
      await owner?.$disconnect();
    });
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const read = (actor = manager, warehouse = warehouseId) =>
      context(actor, warehouse, 'asn_review.read');
    const write = (actor = manager, warehouse = warehouseId) =>
      context(actor, warehouse, 'asn_review.create');
    async function ready(receivedQty = 7) {
      const f = await fixture(false, receivedQty);
      if (f.recordId)
        await inspections.propose(
          f.asnId,
          f.recordId,
          { ...input(), acceptedQty: receivedQty },
          context(staff, warehouseId, 'asn_qc.create'),
        );
      if (receivedQty !== 10)
        await discrepancies.report(
          f.asnId,
          {
            operationKey: randomUUID(),
            expectedVersion: f.recordId ? 3 : 2,
            inboundLineId: f.lineId,
            discrepancyType: receivedQty < 10 ? 'SHORT' : 'OVER',
            reason: 'Physical count confirmed',
          },
          context(staff, warehouseId, 'asn_discrepancy.create'),
        );
      return f;
    }
    async function command(
      f: Fixture,
      decision: ReceiptReviewInput['decision'] = 'APPROVE',
    ): Promise<ReceiptReviewInput> {
      const state = await reviews.get(f.asnId, read());
      return {
        operationKey: randomUUID(),
        expectedVersion: state.receiptVersion,
        decision,
        reason: 'Reviewed the physical count and current QC evidence',
        inspectionIds: state.inspectionIds,
        discrepancyIds: state.discrepancyIds,
      };
    }
    async function bins(
      zoneType: 'RECEIVING' | 'QUARANTINE' | 'STORAGE' = 'RECEIVING',
      capacity = 1000000n,
    ) {
      const zone = await owner.warehouseZone.create({
        data: { warehouseId, code: randomUUID(), zoneType, isActive: true },
      });
      return owner.binLocation.create({
        data: {
          warehouseId,
          zoneId: zone.id,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: capacity,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
    }
    async function approved() {
      const f = await ready();
      await reviews.decide(f.asnId, await command(f), write());
      if (!f.recordId) throw new Error('Physical record missing');
      const state = await stock.get(
        f.asnId,
        f.recordId,
        context(staff, warehouseId, 'asn.read'),
      );
      const bin = await bins();
      return {
        ...f,
        recordId: f.recordId,
        bin,
        input: {
          operationKey: randomUUID(),
          expectedVersion: state.receiptVersion,
          binId: bin.id,
        },
      };
    }
    const receiving = () => context(staff, warehouseId, 'inventory.update');
    it('posts the reviewed actual quantity through P3, preserves physical provenance and stays non-sellable', async () => {
      const f = await approved();
      const physical = await owner.receivingRecord.findUniqueOrThrow({
        where: { id: f.recordId },
      });
      const result = await stock.post(
        f.asnId,
        f.recordId,
        f.input,
        receiving(),
      );
      expect(result.recognizedQty).toBe(7);
      expect(result.items).toHaveLength(1);
      const position = await owner.inventoryStock.findUniqueOrThrow({
        where: { id: result.items[0]?.stockId },
      });
      expect(position).toMatchObject({
        onHandQty: 7,
        reservedQty: 0,
        stockState: 'RECEIVING',
        lotId: physical.lotId,
        binId: f.bin.id,
      });
      expect(
        await owner.receivingRecord.findUniqueOrThrow({
          where: { id: f.recordId },
        }),
      ).toEqual(physical);
      const state = await stock.get(
        f.asnId,
        f.recordId,
        context(staff, warehouseId, 'asn.read'),
      );
      expect(state).toMatchObject({ canPost: false, recognizedQty: 7 });
      expect(JSON.stringify(result)).not.toMatch(
        /tenantId|actor|operationKey|onHandAfter|declared/,
      );
    });
    it('replays exactly, rejects changed locations/new operations/other actors and never duplicates ledger or event', async () => {
      const f = await approved(),
        first = await stock.post(f.asnId, f.recordId, f.input, receiving());
      expect(
        await stock.post(
          f.asnId,
          f.recordId,
          { ...f.input, expectedVersion: 1 },
          receiving(),
        ),
      ).toEqual(first);
      const other = await bins();
      await expect(
        stock.post(
          f.asnId,
          f.recordId,
          { ...f.input, binId: other.id },
          receiving(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_CONFLICT' });
      await expect(
        stock.post(
          f.asnId,
          f.recordId,
          { ...f.input, operationKey: randomUUID() },
          receiving(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_CONFLICT' });
      await expect(
        stock.post(
          f.asnId,
          f.recordId,
          f.input,
          context(otherStaff, warehouseId, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_CONFLICT' });
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.recordId, type: 'RECEIVE' },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: {
            type: 'inventory.receive_committed',
            payload: { path: ['operationKey'], string_contains: f.recordId },
          },
        }),
      ).toBe(1);
    });
    it('serializes competing operation keys against the same physical record', async () => {
      const f = await approved();
      const results = await Promise.allSettled([
        stock.post(f.asnId, f.recordId, f.input, receiving()),
        stock.post(
          f.asnId,
          f.recordId,
          { ...f.input, operationKey: randomUUID() },
          receiving(),
        ),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.recordId, type: 'RECEIVE' },
        }),
      ).toBe(1);
    });
    it('blocks pending/returned evidence, stale revisions and foreign ASN identity', async () => {
      const pending = await ready(),
        bin = await bins();
      if (!pending.recordId) throw new Error('No record');
      const input = {
        operationKey: randomUUID(),
        expectedVersion: 4,
        binId: bin.id,
      };
      await expect(
        stock.post(pending.asnId, pending.recordId, input, receiving()),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_CONFLICT' });
      await reviews.decide(
        pending.asnId,
        await command(pending, 'RETURN'),
        write(),
      );
      await expect(
        stock.post(pending.asnId, pending.recordId, input, receiving()),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_CONFLICT' });
      const f = await approved();
      await expect(
        stock.post(
          f.asnId,
          f.recordId,
          { ...f.input, expectedVersion: 1 },
          receiving(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_CONFLICT' });
      await expect(
        stock.post(randomUUID(), f.recordId, f.input, receiving()),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_NOT_FOUND' });
    });
    it('rolls back wrong bin types, capacity and cross-Seller occupancy without journaling an operation', async () => {
      const f = await approved(),
        wrong = await bins('STORAGE'),
        small = await bins('RECEIVING', 1n);
      for (const binId of [wrong.id, randomUUID()])
        await expect(
          stock.post(f.asnId, f.recordId, { ...f.input, binId }, receiving()),
        ).rejects.toMatchObject({ code: 'INBOUND.STOCK_CONFLICT' });
      await expect(
        stock.post(
          f.asnId,
          f.recordId,
          { ...f.input, binId: small.id },
          receiving(),
        ),
      ).rejects.toMatchObject({
        code: 'INBOUND.STOCK_CAPACITY_EXCEEDED',
        messageKey: 'inbound.stockCapacityExceeded',
        details: {
          binId: small.id,
          reason: 'WEIGHT',
          requiredWeightG: '700',
          availableWeightG: '1',
        },
      });
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.recordId, type: 'RECEIVE' },
        }),
      ).toBe(0);
      await stock.post(f.asnId, f.recordId, f.input, receiving());
      const foreignSeller = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Different bin owner',
          slug: randomUUID(),
        },
      });
      const occupied = await bins();
      await owner.binOccupancy.create({
        data: {
          binId: occupied.id,
          warehouseId,
          tenantId: foreignSeller.id,
          claimedAt: now,
        },
      });
      const another = await approved();
      const locations = await stock.get(
        another.asnId,
        another.recordId,
        context(staff, warehouseId, 'asn.read'),
      );
      expect(
        locations.bins.find((bin) => bin.id === occupied.id),
      ).toMatchObject({ primaryBlocker: 'OWNER' });
      await expect(
        stock.post(
          another.asnId,
          another.recordId,
          { ...another.input, binId: occupied.id },
          receiving(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_CONFLICT' });
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: another.recordId, type: 'RECEIVE' },
        }),
      ).toBe(0);
    });
    it('projects SKU dimensions, total limits and remaining capacity while disabling weight, volume and occupied bins', async () => {
      const f = await approved();
      const weightLimited = await bins('RECEIVING', 699n);
      const volumeLimited = await bins();
      await owner.binLocation.update({
        where: { id: volumeLimited.id },
        data: { maxVolumeM3: '0.006999' },
      });
      const exact = await bins('RECEIVING', 700n);
      await owner.binLocation.update({
        where: { id: exact.id },
        data: { maxVolumeM3: '0.007' },
      });
      const state = await stock.get(
        f.asnId,
        f.recordId,
        context(staff, warehouseId, 'asn.read'),
      );
      expect(state.load).toEqual({
        unitWeightG: 100,
        lengthCm: '10',
        widthCm: '10',
        heightCm: '10',
        unitVolumeM3: '0.001000',
        primaryQty: 7,
        quarantineQty: 0,
        primaryRequiresQuarantine: false,
      });
      expect(state.bins.find((b) => b.id === weightLimited.id)).toMatchObject({
        primaryBlocker: 'WEIGHT',
        availableWeightG: '699',
      });
      expect(state.bins.find((b) => b.id === volumeLimited.id)).toMatchObject({
        primaryBlocker: 'VOLUME',
        availableVolumeM3: '0.006999',
      });
      expect(state.bins.find((b) => b.id === exact.id)).toMatchObject({
        primaryBlocker: null,
        maxWeightG: '700',
        maxVolumeM3: '0.007000',
      });
      expect(JSON.stringify(state)).not.toMatch(
        /sellerAllowed|tenantId|declaredValue|declaredCost/,
      );
      const command = { ...f.input, binId: exact.id };
      const posted = await stock.post(
        f.asnId,
        f.recordId,
        command,
        receiving(),
      );
      expect(
        await stock.post(f.asnId, f.recordId, command, receiving()),
      ).toEqual(posted);
      const another = await approved();
      const current = await stock.get(
        another.asnId,
        another.recordId,
        context(manager, warehouseId, 'asn.read'),
      );
      expect(current.bins.find((b) => b.id === exact.id)).toMatchObject({
        availableWeightG: '0',
        availableVolumeM3: '0.000000',
        primaryBlocker: 'WEIGHT',
      });
      await expect(
        stock.post(
          another.asnId,
          another.recordId,
          { ...another.input, binId: volumeLimited.id },
          receiving(),
        ),
      ).rejects.toMatchObject({
        code: 'INBOUND.STOCK_CAPACITY_EXCEEDED',
        details: { reason: 'VOLUME', requiredVolumeM3: '0.007000' },
      });
      expect(
        await owner.inventoryOperationRecord.count({
          where: {
            tenantId,
            operationKey: { contains: another.input.operationKey },
          },
        }),
      ).toBe(0);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: another.recordId, type: 'RECEIVE' },
        }),
      ).toBe(0);
    });

    it('serializes two different receipts competing for the same remaining bin capacity', async () => {
      const first = await approved();
      const second = await approved();
      const destination = await bins('RECEIVING', 1000n);
      const results = await Promise.allSettled([
        stock.post(
          first.asnId,
          first.recordId,
          { ...first.input, binId: destination.id },
          receiving(),
        ),
        stock.post(
          second.asnId,
          second.recordId,
          { ...second.input, binId: destination.id },
          receiving(),
        ),
      ]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        results.find((result) => result.status === 'rejected'),
      ).toMatchObject({
        status: 'rejected',
        reason: { code: 'INBOUND.STOCK_CAPACITY_EXCEEDED' },
      });
      expect(
        await owner.inventoryStock.aggregate({
          where: { binId: destination.id },
          _sum: { onHandQty: true },
        }),
      ).toMatchObject({ _sum: { onHandQty: 7 } });
    });

    async function reviewedPartition(
      acceptedQty: number,
      quarantinedQty: number,
      rejectedQty: number,
    ) {
      const f = await fixture(false, 7);
      if (!f.recordId) throw new Error('Missing record');
      const qc = await inspections.propose(
        f.asnId,
        f.recordId,
        {
          ...input(),
          acceptedQty,
          quarantinedQty,
          rejectedQty,
          reasonCode: 'OTHER',
          reason: 'Physical quality exception verified',
        },
        context(staff, warehouseId, 'asn_qc.create'),
      );
      await discrepancies.report(
        f.asnId,
        {
          operationKey: randomUUID(),
          expectedVersion: 3,
          inboundLineId: f.lineId,
          discrepancyType: 'SHORT',
          reason: 'Counted 7, declared 10',
        },
        context(staff, warehouseId, 'asn_discrepancy.create'),
      );
      await discrepancies.report(
        f.asnId,
        {
          operationKey: randomUUID(),
          expectedVersion: 4,
          inboundLineId: f.lineId,
          receivingRecordId: f.recordId,
          discrepancyType: 'OTHER',
          reason: 'QC exception reviewed',
        },
        context(staff, warehouseId, 'asn_discrepancy.create'),
      );
      await reviews.decide(f.asnId, await command(f), write());
      expect(qc.inspectionVersion).toBe(1);
      const state = await stock.get(
        f.asnId,
        f.recordId,
        context(staff, warehouseId, 'asn.read'),
      );
      return { ...f, recordId: f.recordId, version: state.receiptVersion };
    }
    it('splits quarantined stock, excludes rejected units and requires a separate quarantine location atomically', async () => {
      const f = await reviewedPartition(4, 2, 1),
        bin = await bins(),
        quarantine = await bins('QUARANTINE');
      const input = {
        operationKey: randomUUID(),
        expectedVersion: f.version,
        binId: bin.id,
      };
      await expect(
        stock.post(f.asnId, f.recordId, input, receiving()),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_CONFLICT' });
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.recordId, type: 'RECEIVE' },
        }),
      ).toBe(0);
      const tooSmallQuarantine = await bins('QUARANTINE', 100n);
      await expect(
        stock.post(
          f.asnId,
          f.recordId,
          { ...input, quarantineBinId: tooSmallQuarantine.id },
          receiving(),
        ),
      ).rejects.toMatchObject({
        code: 'INBOUND.STOCK_CAPACITY_EXCEEDED',
        details: { binId: tooSmallQuarantine.id, requiredWeightG: '200' },
      });
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.recordId, type: 'RECEIVE' },
        }),
      ).toBe(0);
      expect(
        await owner.inventoryStock.count({ where: { binId: bin.id } }),
      ).toBe(0);
      const result = await stock.post(
        f.asnId,
        f.recordId,
        { ...input, quarantineBinId: quarantine.id },
        receiving(),
      );
      expect(result.recognizedQty).toBe(6);
      expect(result.items.map((i) => i.quantity).sort()).toEqual([2, 4]);
      const positions = await owner.inventoryStock.findMany({
        where: { id: { in: result.items.map((i) => i.stockId) } },
      });
      expect(positions.map((s) => s.stockState).sort()).toEqual([
        'QUARANTINE',
        'RECEIVING',
      ]);
    });
    it('does not invent stock for an entirely rejected physical receipt', async () => {
      const f = await reviewedPartition(0, 0, 7),
        bin = await bins();
      expect(
        await stock.get(
          f.asnId,
          f.recordId,
          context(staff, warehouseId, 'asn.read'),
        ),
      ).toMatchObject({ canPost: false, recognizedQty: 0 });
      await expect(
        stock.post(
          f.asnId,
          f.recordId,
          {
            operationKey: randomUUID(),
            expectedVersion: f.version,
            binId: bin.id,
          },
          receiving(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_CONFLICT' });
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.recordId, type: 'RECEIVE' },
        }),
      ).toBe(0);
    });
    it('reads only SKU metadata associated with approved actual evidence and cannot mutate it', async () => {
      const f = await approved();
      await app.withOrcaContext(receiving(), async (tx) => {
        expect(
          await tx.product.findMany({
            where: { id: { in: [productId, expiryProduct] } },
            select: { id: true },
          }),
        ).toEqual([{ id: productId }]);
      });
      await expect(
        app.withOrcaContext(receiving(), (tx) =>
          tx.product.update({
            where: { id: productId },
            data: { weightG: 101 },
          }),
        ),
      ).rejects.toThrow();
      expect(
        (await owner.product.findUniqueOrThrow({ where: { id: productId } }))
          .weightG,
      ).toBe(100);
      await stock.post(f.asnId, f.recordId, f.input, receiving());
    });
    it('denies Manager writes, mixed/foreign scope and assignment revoked after the page was opened', async () => {
      const f = await approved();
      await expect(
        stock.post(
          f.asnId,
          f.recordId,
          f.input,
          context(manager, warehouseId, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_FORBIDDEN' });
      await expect(
        stock.post(f.asnId, f.recordId, f.input, { ...receiving(), tenantId }),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_FORBIDDEN' });
      await expect(
        stock.post(
          f.asnId,
          f.recordId,
          f.input,
          context(staff, otherWarehouse, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_NOT_FOUND' });
      await owner.platformUserWarehouse.updateMany({
        where: { platformUserId: otherStaff, warehouseId },
        data: { revokedAt: now },
      });
      await expect(
        stock.post(
          f.asnId,
          f.recordId,
          f.input,
          context(otherStaff, warehouseId, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_NOT_FOUND' });
    });
    it('records every finalized lot into an eligible staging bin automatically and skips it on retry', async () => {
      const f = await approved();
      const staffWrite = context(staff, warehouseId, 'inventory.update');

      const first = await stock.receiveFinalized(f.asnId, staffWrite);

      expect(first.pending).toEqual([]);
      expect(first.received).toEqual([
        { receivingRecordId: f.recordId, recognizedQty: 7 },
      ]);
      const effects = await owner.inventoryTransaction.findMany({
        where: { refType: 'receiving_record', refId: f.recordId },
      });
      expect(effects).toHaveLength(1);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: effects[0]?.stockId ?? '' },
        }),
      ).toMatchObject({ stockState: 'RECEIVING', onHandQty: 7 });
      expect(await stock.receiveFinalized(f.asnId, staffWrite)).toEqual({
        received: [],
        pending: [],
      });
      expect(
        await owner.inventoryTransaction.count({
          where: { refType: 'receiving_record', refId: f.recordId },
        }),
      ).toBe(1);
    });
    it('rejects automatic recognition by a Manager without any stock effect', async () => {
      const f = await approved();

      await expect(
        stock.receiveFinalized(
          f.asnId,
          context(manager, warehouseId, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.STOCK_FORBIDDEN' });
      expect(
        await owner.inventoryTransaction.count({
          where: { refType: 'receiving_record', refId: f.recordId },
        }),
      ).toBe(0);
    });
  },
);
