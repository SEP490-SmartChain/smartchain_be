import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { type EvidenceStorage, type UploadRateLimiter } from '@orca/shared';
import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { AsnArrivalService } from './asn-arrival.service';
import { ReceiptCountService } from './receipt-count.service';
import { ReceiptEvidenceService } from './receipt-evidence.service';
import { ReceiptInspectionService } from './receipt-inspection.service';
import { ReceiptDiscrepancyService } from './receipt-discrepancy.service';
import type { ReceiptDiscrepancyInput } from '../domain/receipt-discrepancy';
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
  'UC-40 discrepancy reports and real restricted PostgreSQL',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      counts: ReceiptCountService,
      arrival: AsnArrivalService,
      evidence: ReceiptEvidenceService,
      inspections: ReceiptInspectionService,
      discrepancies: ReceiptDiscrepancyService,
      principals: IntegrationPrincipals;
    let staff: string, manager: string, seller: string, otherStaff: string;
    const tenantId = randomUUID(),
      warehouseId = randomUUID(),
      otherWarehouse = randomUUID(),
      productId = randomUUID(),
      expiryProduct = randomUUID();
    const now = new Date('2026-10-11T08:00:00Z');
    const clock: InventoryClock = { now: () => now };
    const storage: EvidenceStorage = {
      signUpload: jest.fn(),
      verify: jest.fn(),
      signDownload: jest.fn(),
    };
    const limiter: UploadRateLimiter = { consume: jest.fn() };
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
    beforeEach(() => {
      jest.resetAllMocks();
      jest.mocked(storage.signUpload).mockResolvedValue({
        method: 'PUT',
        uploadUrl: 'https://storage.example.test/image',
        expiresInSeconds: 900,
        headers: { 'Content-Type': 'image/png' },
      });
      jest.mocked(storage.verify).mockResolvedValue(undefined);
      jest.mocked(storage.signDownload).mockResolvedValue({
        downloadUrl: 'https://storage.example.test/private',
        expiresInSeconds: 300,
      });
      jest
        .mocked(limiter.consume)
        .mockResolvedValue({ isAllowed: true, retryAfterSeconds: 0 });
    });
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('INVENTORY_TEST_OWNER_URL') } },
      });
      app = createInventoryIntegrationPrisma({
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
      evidence = new ReceiptEvidenceService(app, storage, limiter, clock);
      arrival = new AsnArrivalService(app, clock);
      inspections = new ReceiptInspectionService(app, clock);
      discrepancies = new ReceiptDiscrepancyService(app, clock);
    });

    // Immutable proposals are retained in this explicit disposable database. Dispose the
    // whole test database after the suite; do not disable audit triggers for cleanup.
    afterAll(async () => {
      await app?.$disconnect();
      await owner?.$disconnect();
    });
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const read = (actor = staff, warehouse = warehouseId) =>
      context(actor, warehouse, 'asn_discrepancy.read');
    const write = (actor = staff, warehouse = warehouseId) =>
      context(actor, warehouse, 'asn_discrepancy.create');
    const command = (
      f: Fixture,
      type: ReceiptDiscrepancyInput['discrepancyType'] = 'SHORT',
    ): ReceiptDiscrepancyInput => ({
      operationKey: randomUUID(),
      expectedVersion: f.recordId ? 3 : 2,
      inboundLineId: f.lineId,
      discrepancyType: type,
      reason: 'Physical count differs from the seller declaration.',
      ...(!['SHORT', 'OVER'].includes(type)
        ? { receivingRecordId: f.recordId! }
        : {}),
    });
    async function inspected(receivedQty = 7) {
      const f = await fixture(false, receivedQty);
      if (f.recordId)
        await inspections.propose(
          f.asnId,
          f.recordId,
          { ...input(), acceptedQty: receivedQty },
          context(staff, warehouseId, 'asn_qc.create'),
        );
      return f;
    }
    it('reports SHORT from physical count, flags ASN atomically and preserves unapproved evidence/privacy', async () => {
      const f = await inspected();
      const before = await owner.receivingRecord.findUniqueOrThrow({
        where: { id: f.recordId },
      });
      const report = await discrepancies.report(f.asnId, command(f), write());
      expect(report).toMatchObject({
        qty: 3,
        discrepancyType: 'SHORT',
        status: 'OPEN',
        receiptVersion: 4,
        receivingRecordId: null,
        photoIds: [],
      });
      expect(Object.keys(report).sort()).toEqual(
        [
          'id',
          'inboundLineId',
          'receivingRecordId',
          'discrepancyType',
          'qty',
          'reason',
          'photoIds',
          'receiptVersion',
          'status',
          'reportedAt',
        ].sort(),
      );
      expect(
        await owner.receivingRecord.findUniqueOrThrow({
          where: { id: f.recordId },
        }),
      ).toEqual(before);
      expect(
        await owner.inboundShipment.findUnique({ where: { id: f.asnId } }),
      ).toMatchObject({ status: 'DISCREPANCY', version: 4 });
      expect(
        await owner.inboundReceipt.findUnique({ where: { id: f.receiptId } }),
      ).toMatchObject({ version: 4, status: 'RECEIVING' });
      expect((await discrepancies.get(f.asnId, read(manager))).items).toEqual([
        report,
      ]);
      expect(await owner.inventoryStock.count({ where: { tenantId } })).toBe(0);
      expect(
        await owner.inventoryTransaction.count({ where: { tenantId } }),
      ).toBe(0);
    });
    it('waits for QC of every physical lot and preserves lot identity in the comparison', async () => {
      const f = await fixture(false, 7, [3, 4]);
      // Count responses use stable record IDs, not the submitted lot order.
      const acceptedLot = f.lots.find((lot) => lot.receivedQty === 3);
      const quarantinedLot = f.lots.find((lot) => lot.receivedQty === 4);
      if (!acceptedLot || !quarantinedLot)
        throw new Error('The fixture must contain both physical lots');
      await inspections.propose(
        f.asnId,
        acceptedLot.recordId,
        { ...input(), acceptedQty: 3 },
        context(staff, warehouseId, 'asn_qc.create'),
      );
      const partial = await discrepancies.get(f.asnId, read());
      expect(partial.ready).toBe(false);
      expect(partial.lines[0]?.declaredQty).toBeNull();
      await expect(
        discrepancies.report(
          f.asnId,
          { ...command(f), expectedVersion: 3 },
          write(),
        ),
      ).rejects.toThrow();
      await inspections.propose(
        f.asnId,
        quarantinedLot.recordId,
        {
          ...input(),
          expectedVersion: 3,
          acceptedQty: 0,
          quarantinedQty: 4,
          reasonCode: 'OTHER',
          reason: 'Packaging seal needs inspection',
        },
        context(staff, warehouseId, 'asn_qc.create'),
      );
      const complete = await discrepancies.get(f.asnId, read());
      expect(complete.ready).toBe(true);
      expect(complete.lines[0]?.declaredQty).toBeNull();
      expect(complete.lines[0]?.variance).toEqual({
        discrepancyType: 'SHORT',
        qty: 3,
      });
      expect(complete.lines[0]?.exceptions[0]).toMatchObject({
        receivingRecordId: quarantinedLot.recordId,
        lotCode: quarantinedLot.lotCode,
        qty: 4,
        discrepancyType: 'OTHER',
        photoIds: [],
      });
      expect(
        await discrepancies.report(
          f.asnId,
          { ...command(f), expectedVersion: 4 },
          write(),
        ),
      ).toMatchObject({ qty: 3, receiptVersion: 5 });
    });
    it('denies stale assignment after live revocation, including an exact replay', async () => {
      const f = await inspected(),
        c = command(f);
      await discrepancies.report(f.asnId, c, write(otherStaff));
      await owner.platformUserWarehouse.deleteMany({
        where: { platformUserId: otherStaff, warehouseId },
      });
      try {
        await expect(
          discrepancies.get(f.asnId, read(otherStaff)),
        ).rejects.toThrow();
        await expect(
          discrepancies.report(f.asnId, c, write(otherStaff)),
        ).rejects.toThrow();
      } finally {
        await principals.assignWarehouse(otherStaff, warehouseId);
      }
      expect(
        (await discrepancies.get(f.asnId, read(manager))).items,
      ).toHaveLength(1);
    });
    it('does not manufacture a variance for an exact physical count', async () => {
      const f = await inspected(10);
      expect((await discrepancies.get(f.asnId, read())).lines[0]).toMatchObject(
        {
          declaredQty: null,
          variance: null,
          receivedQty: 10,
        },
      );
      for (const type of ['SHORT', 'OVER'] as const) {
        await expect(
          discrepancies.report(f.asnId, command(f, type), write()),
        ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_INVALID' });
      }
      expect(
        await owner.inboundDiscrepancy.count({
          where: { receiptId: f.receiptId },
        }),
      ).toBe(0);
    });
    it('derives OVER from excess units, never client quantities', async () => {
      const f = await inspected(12);
      expect(
        (await discrepancies.get(f.asnId, read(manager))).lines[0],
      ).toMatchObject({
        declaredQty: null,
        variance: { discrepancyType: 'OVER', qty: 2 },
        receivedQty: 12,
      });
      expect(
        await discrepancies.report(f.asnId, command(f, 'OVER'), write()),
      ).toMatchObject({ qty: 2, discrepancyType: 'OVER' });
    });
    it('reports explicitly counted zero without fabricating a lot or QC record', async () => {
      const f = await inspected(0);
      expect(f.recordId).toBeUndefined();
      expect((await discrepancies.get(f.asnId, read())).ready).toBe(true);
      expect(
        await discrepancies.report(f.asnId, command(f), write()),
      ).toMatchObject({ qty: 10, receivingRecordId: null });
    });
    it('replays exact same actor/operation despite old revision, rejects changed reason or actor', async () => {
      const f = await inspected(),
        c = command(f);
      const first = await discrepancies.report(f.asnId, c, write());
      expect(
        await discrepancies.report(
          f.asnId,
          { ...c, expectedVersion: 999 },
          write(),
        ),
      ).toEqual(first);
      await expect(
        discrepancies.report(
          f.asnId,
          { ...c, reason: 'Changed facts' },
          write(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_CONFLICT' });
      await expect(
        discrepancies.report(f.asnId, c, write(otherStaff)),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_CONFLICT' });
      expect(
        await owner.inboundDiscrepancy.count({
          where: { receiptId: f.receiptId },
        }),
      ).toBe(1);
    });
    it('rejects a new operation for the same physical source or stale revision', async () => {
      const f = await inspected();
      await expect(
        discrepancies.report(
          f.asnId,
          { ...command(f), expectedVersion: 2 },
          write(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_CONFLICT' });
      await discrepancies.report(f.asnId, command(f), write());
      await expect(
        discrepancies.report(
          f.asnId,
          { ...command(f), expectedVersion: 4 },
          write(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_CONFLICT' });
    });
    it('withholds variance until all counts and QC are complete and blocks incomplete submission', async () => {
      const f = await fixture();
      expect((await discrepancies.get(f.asnId, read())).lines[0]).toMatchObject(
        { declaredQty: null, variance: null, receivedQty: 7 },
      );
      await expect(
        discrepancies.report(
          f.asnId,
          { ...command(f), expectedVersion: 2 },
          write(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_CONFLICT' });
      expect(
        await owner.inboundDiscrepancy.count({
          where: { receiptId: f.receiptId },
        }),
      ).toBe(0);
      expect(
        await owner.inboundShipment.findUnique({ where: { id: f.asnId } }),
      ).toMatchObject({ status: 'RECEIVING' });
    });
    it('requires explicit counting of every ASN line', async () => {
      const f = await inspected();
      await owner.inboundLine.create({
        data: {
          tenantId,
          warehouseId,
          inboundShipmentId: f.asnId,
          productId,
          lineNo: 2,
          declaredQty: 5,
        },
      });
      expect((await discrepancies.get(f.asnId, read())).ready).toBe(false);
      await expect(
        discrepancies.report(f.asnId, command(f), write()),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_CONFLICT' });
    });
    it('rejects the wrong quantity direction and foreign line/record', async () => {
      const f = await inspected(),
        foreign = await inspected();
      await expect(
        discrepancies.report(f.asnId, command(f, 'OVER'), write()),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_INVALID' });
      await expect(
        discrepancies.report(
          f.asnId,
          { ...command(f), inboundLineId: foreign.lineId },
          write(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_NOT_FOUND' });
      await expect(
        discrepancies.report(
          f.asnId,
          { ...command(f, 'OTHER'), receivingRecordId: foreign.recordId },
          write(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_INVALID' });
    });
    it('derives quality quantity and confirmed photos from the actual damage proposal', async () => {
      const f = await fixture();
      const photo = await evidence.presign(
        f.asnId,
        f.recordId!,
        {
          operationKey: randomUUID(),
          contentType: 'image/png',
          fileSizeBytes: 68,
          sha256: 'a'.repeat(64),
        },
        context(),
      );
      await evidence.confirm(
        f.asnId,
        f.recordId!,
        photo.evidence.id,
        context(staff, warehouseId, 'asn_evidence.update'),
      );
      await inspections.propose(
        f.asnId,
        f.recordId!,
        {
          ...input(),
          acceptedQty: 4,
          quarantinedQty: 2,
          rejectedQty: 1,
          reasonCode: 'DAMAGED',
          reason: 'Carton crushed',
          photoIds: [photo.evidence.id],
        },
        context(staff, warehouseId, 'asn_qc.create'),
      );
      expect(
        await discrepancies.report(f.asnId, command(f, 'DAMAGED'), write()),
      ).toMatchObject({
        qty: 3,
        photoIds: [photo.evidence.id],
        receivingRecordId: f.recordId,
      });
    });
    it('supports a short-shelf-life report without accepting ineligible units', async () => {
      const f = await fixture(true);
      await inspections.propose(
        f.asnId,
        f.recordId!,
        {
          ...input(),
          acceptedQty: 0,
          quarantinedQty: 7,
          reasonCode: 'SHORT_SHELF_LIFE',
          reason: 'Only five shelf-life days remain',
        },
        context(staff, warehouseId, 'asn_qc.create'),
      );
      expect(
        await discrepancies.report(
          f.asnId,
          command(f, 'SHORT_SHELF_LIFE'),
          write(),
        ),
      ).toMatchObject({ qty: 7, photoIds: [] });
    });
    it('enforces live Staff role, assignment, selected warehouse and pure platform identity', async () => {
      const f = await inspected();
      for (const actor of [
        manager,
        await principals.platformUser('ORCA_ADMIN'),
        await principals.platformUser('OPS_DISPATCHER'),
      ]) {
        await expect(
          discrepancies.report(f.asnId, command(f), write(actor)),
        ).rejects.toThrow();
      }
      await expect(
        discrepancies.get(f.asnId, read(staff, otherWarehouse)),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_NOT_FOUND' });
      await expect(
        discrepancies.report(f.asnId, command(f), { ...write(), tenantId }),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_FORBIDDEN' });
      await expect(
        discrepancies.get(f.asnId, {
          actorScope: 'TENANT',
          sellerUserId: seller,
          tenantId,
          action: 'asn_discrepancy.read',
          warehouseId,
        }),
      ).rejects.toMatchObject({ code: 'INBOUND.DISCREPANCY_FORBIDDEN' });
    });
    it('serializes concurrent identical operations and different keys for the same source', async () => {
      const f = await inspected(),
        c = command(f);
      const results = await Promise.all([
        discrepancies.report(f.asnId, c, write()),
        discrepancies.report(f.asnId, c, write()),
      ]);
      expect(results[0]).toEqual(results[1]);
      const next = await inspected();
      const race = await Promise.allSettled([
        discrepancies.report(next.asnId, command(next), write()),
        discrepancies.report(next.asnId, command(next), write()),
      ]);
      expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        await owner.inboundDiscrepancy.count({
          where: { receiptId: next.receiptId },
        }),
      ).toBe(1);
    });
    async function rawReport(f: Fixture, qty = 3, advance = true) {
      return app.withOrcaContext(write(), async (tx) => {
        const count = await tx.receiptCount.findFirstOrThrow({
          where: { receiptId: f.receiptId },
        });
        await tx.inboundDiscrepancy.create({
          data: {
            tenantId,
            warehouseId,
            receiptId: f.receiptId,
            inboundLineId: f.lineId,
            qty,
            discrepancyType: 'SHORT',
            reason: 'Physical short',
            operationKey: randomUUID(),
            sourceRef: `count:${count.id}:SHORT`,
            payloadHash: 'a'.repeat(64),
            receiptVersion: 4,
            reportedByPlatformUserId: staff,
            createdAt: now,
          },
        });
        if (advance) {
          await tx.inboundReceipt.update({
            where: { id: f.receiptId },
            data: { version: { increment: 1 } },
          });
          await tx.inboundShipment.update({
            where: { id: f.asnId },
            data: { status: 'DISCREPANCY', version: { increment: 1 } },
          });
        }
      });
    }
    it('rejects forged quantities at the DB boundary and rolls back omitted parent effects', async () => {
      const f = await inspected();
      await expect(rawReport(f, 99)).rejects.toThrow();
      await expect(rawReport(f, 3, false)).rejects.toThrow();
      expect(
        await owner.inboundDiscrepancy.count({
          where: { receiptId: f.receiptId },
        }),
      ).toBe(0);
      expect(
        await owner.inboundReceipt.findUnique({ where: { id: f.receiptId } }),
      ).toMatchObject({ version: 3 });
    });
    it('keeps report evidence immutable even through owner fixture connection', async () => {
      const f = await inspected(),
        report = await discrepancies.report(f.asnId, command(f), write());
      await expect(
        owner.inboundDiscrepancy.update({
          where: { id: report.id },
          data: { qty: 1 },
        }),
      ).rejects.toThrow();
      await expect(
        owner.inboundDiscrepancy.delete({ where: { id: report.id } }),
      ).rejects.toThrow();
    });
  },
);
