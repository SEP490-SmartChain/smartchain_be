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
  'UC-39 immutable QC proposal and real restricted PostgreSQL',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      counts: ReceiptCountService,
      arrival: AsnArrivalService,
      evidence: ReceiptEvidenceService,
      inspections: ReceiptInspectionService,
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
    async function fixture(shortLife = false) {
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
          receivedQty: 7,
          lots: [
            {
              lotCode: `QC-${randomUUID()}`,
              receivedQty: 7,
              ...(shortLife
                ? { manufacturedOn: '2026-07-08', expiresOn: '2026-10-16' }
                : {}),
            },
          ],
        },
        context(staff, warehouseId, 'asn_count.create'),
      );
      const lot = counted.lots[0];
      if (!lot) throw new Error('The photo fixture requires a counted lot.');
      return {
        asnId: asn.id,
        recordId: lot.recordId,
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
    });

    // Immutable proposals are retained in this explicit disposable database. Dispose the
    // whole test database after the suite; do not disable audit triggers for cleanup.
    afterAll(async () => {
      await app?.$disconnect();
      await owner?.$disconnect();
    });
    const qcContext = (
      actor = staff,
      warehouse = warehouseId,
      action: OrcaRlsContext['action'] = 'asn_qc.create',
    ) => context(actor, warehouse, action);
    async function photo(
      f: Awaited<ReturnType<typeof fixture>>,
      confirmed = true,
    ) {
      const signed = await evidence.presign(
        f.asnId,
        f.recordId,
        {
          operationKey: randomUUID(),
          contentType: 'image/png',
          fileSizeBytes: 68,
          sha256: 'a'.repeat(64),
        },
        context(),
      );
      if (confirmed)
        await evidence.confirm(
          f.asnId,
          f.recordId,
          signed.evidence.id,
          context(staff, warehouseId, 'asn_evidence.update'),
        );
      return signed.evidence.id;
    }
    it('partitions actual units, queues review and leaves physical approval/stock untouched', async () => {
      const f = await fixture();
      const command = input();
      const saved = await inspections.propose(
        f.asnId,
        f.recordId,
        command,
        qcContext(),
      );
      expect(saved).toMatchObject({
        acceptedQty: 7,
        quarantinedQty: 0,
        rejectedQty: 0,
        receiptVersion: 3,
        inspectionVersion: 1,
        status: 'PROPOSED',
      });
      expect(Object.keys(saved).sort()).toEqual(
        [
          'id',
          'receivingRecordId',
          'inspectionVersion',
          'receiptVersion',
          'acceptedQty',
          'quarantinedQty',
          'rejectedQty',
          'reasonCode',
          'reason',
          'photoIds',
          'inspectedAt',
          'status',
        ].sort(),
      );
      expect(
        await owner.receivingRecord.findUniqueOrThrow({
          where: { id: f.recordId },
        }),
      ).toMatchObject({
        receivedQty: 7,
        acceptedQty: 0,
        rejectedQty: 0,
        qcState: 'REVIEW_REQUIRED',
        approvedByPlatformUserId: null,
        evidenceKey: null,
      });
      expect(
        await owner.inboundReceipt.findUniqueOrThrow({
          where: { id: f.receiptId },
        }),
      ).toMatchObject({ version: 3, status: 'RECEIVING' });
      expect(
        await owner.inboundShipment.findUniqueOrThrow({
          where: { id: f.asnId },
        }),
      ).toMatchObject({ status: 'RECEIVING' });
      expect(
        await owner.qCResult.findMany({
          where: { receiptInspectionId: saved.id },
        }),
      ).toEqual([
        expect.objectContaining({
          conditionCode: 'ACCEPTED',
          qty: 7,
          status: 'PROPOSED',
          reviewedByPlatformUserId: null,
        }),
      ]);
      expect(await owner.inventoryStock.count({ where: { tenantId } })).toBe(0);
      expect(
        await owner.inventoryTransaction.count({ where: { tenantId } }),
      ).toBe(0);
    });
    it('records all three dispositions with verified server-derived damage evidence', async () => {
      const f = await fixture(),
        photoId = await photo(f);
      const saved = await inspections.propose(
        f.asnId,
        f.recordId,
        {
          ...input(),
          acceptedQty: 4,
          quarantinedQty: 2,
          rejectedQty: 1,
          reasonCode: 'DAMAGED',
          reason: ' Wet cartons ',
          photoIds: [photoId],
        },
        qcContext(),
      );
      expect(saved.reason).toBe('Wet cartons');
      const rows = await owner.qCResult.findMany({
        where: { receiptInspectionId: saved.id },
        orderBy: { conditionCode: 'asc' },
      });
      expect(rows.map((row) => [row.conditionCode, row.qty])).toEqual([
        ['ACCEPTED', 4],
        ['QUARANTINED', 2],
        ['REJECTED', 1],
      ]);
      const stored = await owner.receiptEvidence.findUniqueOrThrow({
        where: { id: photoId },
      });
      expect(
        rows.every(
          (row) =>
            row.evidenceKey === stored.objectKey && row.status === 'PROPOSED',
        ),
      ).toBe(true);
    });
    it('replays a lost response with the same operation and ignores changed retry revision', async () => {
      const f = await fixture(),
        command = input();
      const first = await inspections.propose(
        f.asnId,
        f.recordId,
        command,
        qcContext(),
      );
      expect(
        await inspections.propose(
          f.asnId,
          f.recordId,
          { ...command, expectedVersion: 99 },
          qcContext(),
        ),
      ).toEqual(first);
      expect(
        await owner.receiptInspection.count({
          where: { receivingRecordId: f.recordId },
        }),
      ).toBe(1);
      expect(
        await owner.inboundReceipt.findUniqueOrThrow({
          where: { id: f.receiptId },
        }),
      ).toMatchObject({ version: 3 });
      await expect(
        inspections.propose(
          f.asnId,
          f.recordId,
          { ...command, acceptedQty: 6 },
          qcContext(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.QC_CONFLICT' });
      await expect(
        inspections.propose(
          f.asnId,
          f.recordId,
          command,
          qcContext(otherStaff),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.QC_CONFLICT' });
    });
    it('serializes two identical concurrent operations into one proposal', async () => {
      const f = await fixture(),
        command = input();
      const rows = await Promise.all([
        inspections.propose(f.asnId, f.recordId, command, qcContext()),
        inspections.propose(f.asnId, f.recordId, command, qcContext()),
      ]);
      expect(rows[0].id).toBe(rows[1].id);
      expect(
        await owner.receiptInspection.count({
          where: { receivingRecordId: f.recordId },
        }),
      ).toBe(1);
    });
    it('rejects concurrent different proposals and a stale receipt version', async () => {
      const f = await fixture();
      await expect(
        inspections.propose(
          f.asnId,
          f.recordId,
          { ...input(), expectedVersion: 1 },
          qcContext(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.QC_CONFLICT' });
      const outcomes = await Promise.allSettled([
        inspections.propose(f.asnId, f.recordId, input(), qcContext()),
        inspections.propose(f.asnId, f.recordId, input(), qcContext()),
      ]);
      expect(outcomes.filter((row) => row.status === 'fulfilled')).toHaveLength(
        1,
      );
      expect(outcomes.filter((row) => row.status === 'rejected')).toHaveLength(
        1,
      );
      expect(
        await owner.receiptInspection.count({
          where: { receivingRecordId: f.recordId },
        }),
      ).toBe(1);
    });
    it.each([6, 8])(
      'rejects %i classified units for seven observed units without writes',
      async (qty) => {
        const f = await fixture();
        await expect(
          inspections.propose(
            f.asnId,
            f.recordId,
            { ...input(), acceptedQty: qty },
            qcContext(),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.QC_INVALID' });
        expect(
          await owner.receiptInspection.count({
            where: { receivingRecordId: f.recordId },
          }),
        ).toBe(0);
        expect(
          await owner.receivingRecord.findUniqueOrThrow({
            where: { id: f.recordId },
          }),
        ).toMatchObject({ qcState: 'PENDING' });
      },
    );
    it('accepts an all-quarantine short shelf-life proposal and rejects acceptance', async () => {
      const f = await fixture(true);
      await expect(
        inspections.propose(f.asnId, f.recordId, input(), qcContext()),
      ).rejects.toMatchObject({ code: 'INBOUND.QC_INVALID' });
      expect(
        await inspections.propose(
          f.asnId,
          f.recordId,
          {
            ...input(),
            acceptedQty: 0,
            quarantinedQty: 7,
            reasonCode: 'SHORT_SHELF_LIFE',
            reason: 'Below intake threshold',
          },
          qcContext(),
        ),
      ).toMatchObject({ acceptedQty: 0, quarantinedQty: 7 });
    });
    it('rejects missing, unverified and foreign photos; no QC header is persisted', async () => {
      const f = await fixture(),
        other = await fixture(),
        pending = await photo(f, false),
        foreign = await photo(other);
      for (const photoId of [randomUUID(), pending, foreign]) {
        await expect(
          inspections.propose(
            f.asnId,
            f.recordId,
            {
              ...input(),
              acceptedQty: 6,
              quarantinedQty: 1,
              reasonCode: 'DAMAGED',
              reason: 'Crushed',
              photoIds: [photoId],
            },
            qcContext(),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.QC_INVALID' });
      }
      expect(
        await owner.receiptInspection.count({
          where: { receivingRecordId: f.recordId },
        }),
      ).toBe(0);
    });
    it('lets assigned Manager read proposals without granting proposal writes', async () => {
      const f = await fixture();
      await inspections.propose(f.asnId, f.recordId, input(), qcContext());
      const result = await inspections.get(
        f.asnId,
        f.recordId,
        qcContext(manager, warehouseId, 'asn_qc.read'),
      );
      expect(result).toMatchObject({
        receivedQty: 7,
        receiptVersion: 3,
        qcState: 'REVIEW_REQUIRED',
      });
      expect(result.items).toHaveLength(1);
      await expect(
        inspections.propose(f.asnId, f.recordId, input(), qcContext(manager)),
      ).rejects.toMatchObject({ code: 'INBOUND.QC_NOT_FOUND' });
    });
    it('denies another warehouse, wrong ASN and a revoked assignment on replay/read', async () => {
      const f = await fixture(),
        other = await fixture(),
        command = input();
      await expect(
        inspections.propose(
          f.asnId,
          f.recordId,
          command,
          qcContext(staff, otherWarehouse),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.QC_NOT_FOUND' });
      await expect(
        inspections.propose(other.asnId, f.recordId, command, qcContext()),
      ).rejects.toMatchObject({ code: 'INBOUND.QC_NOT_FOUND' });
      await inspections.propose(f.asnId, f.recordId, command, qcContext());
      await owner.platformUserWarehouse.deleteMany({
        where: { platformUserId: staff, warehouseId },
      });
      try {
        await expect(
          inspections.propose(f.asnId, f.recordId, command, qcContext()),
        ).rejects.toMatchObject({ code: 'INBOUND.QC_NOT_FOUND' });
        await expect(
          inspections.get(
            f.asnId,
            f.recordId,
            qcContext(staff, warehouseId, 'asn_qc.read'),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.QC_NOT_FOUND' });
      } finally {
        await principals.assignWarehouse(staff, warehouseId);
      }
    });
    it('denies mixed seller/platform identities and missing selected warehouse', async () => {
      const f = await fixture();
      for (const changed of [{ tenantId }, { warehouseId: undefined }])
        await expect(
          inspections.propose(f.asnId, f.recordId, input(), {
            ...qcContext(),
            ...changed,
          }),
        ).rejects.toMatchObject({ code: 'INBOUND.QC_FORBIDDEN' });
    });
    it('SQL cannot approve counts, rewrite physical quantities or advance ASN state', async () => {
      const f = await fixture();
      for (const data of [
        { qcState: 'APPROVED' as const },
        { receivedQty: 9 },
        { acceptedQty: 7 },
      ])
        await expect(
          app.withOrcaContext(qcContext(), (tx) =>
            tx.receivingRecord.update({ where: { id: f.recordId }, data }),
          ),
        ).rejects.toThrow();
      await expect(
        app.withOrcaContext(qcContext(), (tx) =>
          tx.inboundShipment.update({
            where: { id: f.asnId },
            data: { status: 'COMPLETED' },
          }),
        ),
      ).rejects.toThrow();
      expect(
        await owner.receivingRecord.findUniqueOrThrow({
          where: { id: f.recordId },
        }),
      ).toMatchObject({ qcState: 'PENDING', receivedQty: 7, acceptedQty: 0 });
    });
    it.each(['findings', 'revision'])(
      'SQL rolls back missing %s and forbids receipt-only revision changes',
      async (omitted) => {
        const f = await fixture();
        await expect(
          app.withOrcaContext(qcContext(), (tx) =>
            tx.inboundReceipt.update({
              where: { id: f.receiptId },
              data: { version: { increment: 1 } },
            }),
          ),
        ).rejects.toThrow();
        await expect(
          app.withOrcaContext(qcContext(), async (tx) => {
            const record = await owner.receivingRecord.findUniqueOrThrow({
              where: { id: f.recordId },
            });
            const proposal = await tx.receiptInspection.create({
              data: {
                tenantId: record.tenantId,
                warehouseId,
                receivingRecordId: f.recordId,
                operationKey: randomUUID(),
                payloadHash: 'a'.repeat(64),
                inspectionVersion: 1,
                receiptVersion: 3,
                acceptedQty: 7,
                quarantinedQty: 0,
                rejectedQty: 0,
                reasonCode: 'NONE',
                reason: '',
                photoIds: [],
                inspectedByPlatformUserId: staff,
                inspectedAt: now,
                status: 'PROPOSED',
              },
            });
            if (omitted !== 'findings') {
              await tx.qCResult.create({
                data: {
                  receivingRecordId: f.recordId,
                  tenantId: record.tenantId,
                  warehouseId,
                  receiptInspectionId: proposal.id,
                  inspectionVersion: 1,
                  conditionCode: 'ACCEPTED',
                  qty: 7,
                  reason: '',
                  inspectedByPlatformUserId: staff,
                  status: 'PROPOSED',
                },
              });
            }
            await tx.receivingRecord.update({
              where: { id: f.recordId },
              data: { qcState: 'REVIEW_REQUIRED' },
            });
            if (omitted !== 'revision') {
              await tx.inboundReceipt.update({
                where: { id: f.receiptId },
                data: { version: { increment: 1 } },
              });
            }
          }),
        ).rejects.toThrow();
        expect(
          await owner.receiptInspection.count({
            where: { receivingRecordId: f.recordId },
          }),
        ).toBe(0);
        expect(
          await owner.receivingRecord.findUniqueOrThrow({
            where: { id: f.recordId },
          }),
        ).toMatchObject({ qcState: 'PENDING' });
        expect(
          await owner.inboundReceipt.findUniqueOrThrow({
            where: { id: f.receiptId },
          }),
        ).toMatchObject({ version: 2 });
      },
    );
    it('SQL guards immutable headers/findings even against privileged accidental edits', async () => {
      const f = await fixture(),
        saved = await inspections.propose(
          f.asnId,
          f.recordId,
          input(),
          qcContext(),
        );
      await expect(
        owner.receiptInspection.update({
          where: { id: saved.id },
          data: { acceptedQty: 6 },
        }),
      ).rejects.toThrow();
      await expect(
        owner.receiptInspection.delete({ where: { id: saved.id } }),
      ).rejects.toThrow();
      await expect(
        owner.qCResult.updateMany({
          where: { receiptInspectionId: saved.id },
          data: { status: 'APPROVED' },
        }),
      ).rejects.toThrow();
      await expect(
        owner.qCResult.deleteMany({ where: { receiptInspectionId: saved.id } }),
      ).rejects.toThrow();
    });
  },
);
