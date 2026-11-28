import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  ApplicationError,
  type EvidenceStorage,
  type UploadRateLimiter,
} from '@orca/shared';
import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { AsnArrivalService } from './asn-arrival.service';
import { ReceiptCountService } from './receipt-count.service';
import { ReceiptEvidenceService } from './receipt-evidence.service';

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
  'UC-39 receipt photo provenance and real restricted PostgreSQL',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      counts: ReceiptCountService,
      arrival: AsnArrivalService,
      evidence: ReceiptEvidenceService,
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
    const input = () => ({
      operationKey: randomUUID(),
      expectedRound: 1,
      contentType: 'image/png' as const,
      fileSizeBytes: 68,
      sha256: 'a'.repeat(64),
    });
    async function fixture() {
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
          productId,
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
          lots: [{ lotCode: `PHOTO-${randomUUID()}`, receivedQty: 7 }],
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
    async function sessionFixture() {
      const asn = await owner.inboundShipment.create({
        data: {
          tenantId,
          warehouseId,
          asnCode: `SESSION-${randomUUID()}`,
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
          productId,
          lineNo: 1,
          declaredQty: 10,
        },
      });
      const checked = await arrival.checkIn(
        asn.id,
        1,
        context(staff, warehouseId, 'asn_arrival.create'),
      );
      return { asnId: asn.id, receiptId: checked.receiptId, lineId: line.id };
    }
    it('saves and replays video before counts and retains proof for zero received units', async () => {
      const f = await sessionFixture();
      const metadata = {
        ...input(),
        contentType: 'video/mp4' as const,
        fileSizeBytes: 6 * 1024 * 1024,
      };
      const intent = await evidence.presign(f.asnId, null, metadata, context());
      expect(intent.evidence).toMatchObject({
        receiptId: f.receiptId,
        receivingRecordId: null,
        contentType: 'video/mp4',
      });
      expect(
        await owner.receivingRecord.count({
          where: { receiptId: f.receiptId },
        }),
      ).toBe(0);
      const saved = await evidence.confirm(
        f.asnId,
        null,
        intent.evidence.id,
        context(staff, warehouseId, 'asn_evidence.update'),
      );
      const replay = await evidence.presign(f.asnId, null, metadata, context());
      expect(replay.upload).toBeNull();
      expect(replay.evidence.id).toBe(saved.id);
      await counts.record(
        f.asnId,
        {
          operationKey: randomUUID(),
          expectedVersion: 1,
          inboundLineId: f.lineId,
          receivedQty: 0,
          lots: [],
        },
        context(staff, warehouseId, 'asn_count.create'),
      );
      expect(
        (
          await evidence.list(
            f.asnId,
            null,
            context(manager, warehouseId, 'asn_evidence.read'),
          )
        ).items,
      ).toHaveLength(1);
      const another = await sessionFixture();
      await expect(
        evidence.download(
          another.asnId,
          null,
          saved.id,
          context(manager, warehouseId, 'asn_evidence.read'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_NOT_FOUND' });
      expect(
        await owner.receivingRecord.count({
          where: { receiptId: f.receiptId },
        }),
      ).toBe(0);
    });
    it('does not let another receipt replay an existing video intent', async () => {
      const first = await sessionFixture(),
        second = await sessionFixture(),
        metadata = input();
      await evidence.presign(first.asnId, null, metadata, context());
      await expect(
        evidence.presign(second.asnId, null, metadata, context()),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_CONFLICT' });
    });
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
    });
    afterAll(async () => {
      if (owner) {
        await owner.$transaction([
          owner.outboxEvent.deleteMany({ where: { tenantId } }),
          owner.receiptEvidence.deleteMany({ where: { tenantId } }),
          owner.receivingRecord.deleteMany({ where: { tenantId } }),
          owner.receiptCount.deleteMany({ where: { tenantId } }),
          owner.inboundReceipt.deleteMany({ where: { tenantId } }),
          owner.inboundLine.deleteMany({ where: { tenantId } }),
          owner.inboundShipment.deleteMany({ where: { tenantId } }),
          owner.productLot.deleteMany({ where: { tenantId } }),
          owner.product.deleteMany({ where: { tenantId } }),
        ]);
        await principals?.cleanup();
        await owner.warehouse.deleteMany({
          where: { id: { in: [warehouseId, otherWarehouse] } },
        });
        await owner.tenant.delete({ where: { id: tenantId } });
        await owner.$disconnect();
      }
      await app?.$disconnect();
    });

    it('persists private intent derived from a visible counted record, never client ownership', async () => {
      const f = await fixture(),
        i = input();
      const result = await evidence.presign(f.asnId, f.recordId, i, context());
      expect(result.evidence).toMatchObject({
        receivingRecordId: f.recordId,
        verifiedAt: null,
      });
      expect(jest.mocked(limiter.consume)).toHaveBeenCalledWith(
        tenantId,
        staff,
      );
      expect(storage.signUpload).toHaveBeenCalledWith(
        expect.objectContaining({
          objectKey: `tenants/${tenantId}/warehouses/${warehouseId}/receipts/${f.receiptId}/records/${f.recordId}/evidence/${result.evidence.id}.png`,
          sha256: i.sha256,
        }),
      );
      expect(Object.keys(result.evidence).sort()).toEqual(
        [
          'contentType',
          'createdAt',
          'fileSizeBytes',
          'id',
          'receivingRecordId',
          'verifiedAt',
        ].sort(),
      );
    });
    it('replays a lost presign response without duplicating evidence; changed bytes conflict', async () => {
      const f = await fixture(),
        i = input();
      const first = await evidence.presign(f.asnId, f.recordId, i, context());
      const again = await evidence.presign(f.asnId, f.recordId, i, context());
      expect(again.evidence.id).toBe(first.evidence.id);
      expect(
        await owner.receiptEvidence.count({
          where: { receivingRecordId: f.recordId },
        }),
      ).toBe(1);
      await expect(
        evidence.presign(
          f.asnId,
          f.recordId,
          { ...i, sha256: 'b'.repeat(64) },
          context(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_CONFLICT' });
    });
    it('verifies storage before confirmation, then replays without a second verification', async () => {
      const f = await fixture();
      const signed = await evidence.presign(
        f.asnId,
        f.recordId,
        input(),
        context(),
      );
      const confirmed = await evidence.confirm(
        f.asnId,
        f.recordId,
        signed.evidence.id,
        context(staff, warehouseId, 'asn_evidence.update'),
      );
      expect(confirmed.verifiedAt).toEqual(now);
      expect(storage.verify).toHaveBeenCalledTimes(1);
      expect(
        await evidence.confirm(
          f.asnId,
          f.recordId,
          signed.evidence.id,
          context(staff, warehouseId, 'asn_evidence.update'),
        ),
      ).toEqual(confirmed);
      expect(storage.verify).toHaveBeenCalledTimes(1);
    });
    it('keeps failed verification pending and unavailable for private read', async () => {
      const f = await fixture();
      const signed = await evidence.presign(
        f.asnId,
        f.recordId,
        input(),
        context(),
      );
      jest.mocked(storage.verify).mockRejectedValueOnce(
        new ApplicationError({
          category: 'VALIDATION',
          code: 'UPLOAD.EVIDENCE_INVALID',
          message: 'Missing image',
        }),
      );
      await expect(
        evidence.confirm(
          f.asnId,
          f.recordId,
          signed.evidence.id,
          context(staff, warehouseId, 'asn_evidence.update'),
        ),
      ).rejects.toMatchObject({ code: 'UPLOAD.EVIDENCE_INVALID' });
      expect(
        (
          await owner.receiptEvidence.findUniqueOrThrow({
            where: { id: signed.evidence.id },
          })
        ).verifiedAt,
      ).toBeNull();
      await expect(
        evidence.download(
          f.asnId,
          f.recordId,
          signed.evidence.id,
          context(manager, warehouseId, 'asn_evidence.read'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_UNVERIFIED' });
      expect(storage.signDownload).not.toHaveBeenCalled();
    });
    it('allows Manager to see and read confirmed photos but hides other uploader pending intents', async () => {
      const f = await fixture();
      const signed = await evidence.presign(
        f.asnId,
        f.recordId,
        input(),
        context(),
      );
      expect(
        await evidence.list(
          f.asnId,
          f.recordId,
          context(manager, warehouseId, 'asn_evidence.read'),
        ),
      ).toEqual({ items: [] });
      await evidence.confirm(
        f.asnId,
        f.recordId,
        signed.evidence.id,
        context(staff, warehouseId, 'asn_evidence.update'),
      );
      expect(
        (
          await evidence.list(
            f.asnId,
            f.recordId,
            context(manager, warehouseId, 'asn_evidence.read'),
          )
        ).items,
      ).toHaveLength(1);
      expect(
        await evidence.download(
          f.asnId,
          f.recordId,
          signed.evidence.id,
          context(manager, warehouseId, 'asn_evidence.read'),
        ),
      ).toMatchObject({ id: signed.evidence.id, expiresInSeconds: 300 });
    });
    it('denies another Staff confirming or reusing an uploader’s intent', async () => {
      const f = await fixture(),
        i = input();
      const signed = await evidence.presign(f.asnId, f.recordId, i, context());
      await expect(
        evidence.confirm(
          f.asnId,
          f.recordId,
          signed.evidence.id,
          context(otherStaff, warehouseId, 'asn_evidence.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_FORBIDDEN' });
      await expect(
        evidence.presign(f.asnId, f.recordId, i, context(otherStaff)),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_CONFLICT' });
    });
    it('denies Manager writes at real SQL role resolution', async () => {
      const f = await fixture();
      await expect(
        evidence.presign(f.asnId, f.recordId, input(), context(manager)),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_NOT_FOUND' });
      expect(storage.signUpload).not.toHaveBeenCalled();
    });
    it('denies another warehouse, ASN or receiving record when IDs are guessed', async () => {
      const f = await fixture(),
        other = await fixture();
      const signed = await evidence.presign(
        f.asnId,
        f.recordId,
        input(),
        context(),
      );
      await expect(
        evidence.presign(
          f.asnId,
          f.recordId,
          input(),
          context(staff, otherWarehouse),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_NOT_FOUND' });
      await expect(
        evidence.presign(other.asnId, f.recordId, input(), context()),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_NOT_FOUND' });
      await expect(
        evidence.confirm(
          f.asnId,
          f.recordId,
          randomUUID(),
          context(staff, warehouseId, 'asn_evidence.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_NOT_FOUND' });
      await expect(
        evidence.download(
          other.asnId,
          other.recordId,
          signed.evidence.id,
          context(staff, warehouseId, 'asn_evidence.read'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_NOT_FOUND' });
    });
    it('rechecks live assignment after external storage verification', async () => {
      const f = await fixture();
      const signed = await evidence.presign(
        f.asnId,
        f.recordId,
        input(),
        context(),
      );
      jest.mocked(storage.verify).mockImplementationOnce(async () => {
        await owner.platformUserWarehouse.deleteMany({
          where: { platformUserId: staff, warehouseId },
        });
      });
      try {
        await expect(
          evidence.confirm(
            f.asnId,
            f.recordId,
            signed.evidence.id,
            context(staff, warehouseId, 'asn_evidence.update'),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_NOT_FOUND' });
        expect(
          (
            await owner.receiptEvidence.findUniqueOrThrow({
              where: { id: signed.evidence.id },
            })
          ).verifiedAt,
        ).toBeNull();
      } finally {
        await principals.assignWarehouse(staff, warehouseId);
      }
    });
    it('keeps durable intent when URL signing fails and retries the same operation', async () => {
      const f = await fixture(),
        i = input();
      jest
        .mocked(storage.signUpload)
        .mockRejectedValueOnce(new Error('Storage offline'));
      await expect(
        evidence.presign(f.asnId, f.recordId, i, context()),
      ).rejects.toThrow('Storage offline');
      const result = await evidence.presign(f.asnId, f.recordId, i, context());
      expect(
        await owner.receiptEvidence.count({
          where: { receivingRecordId: f.recordId },
        }),
      ).toBe(1);
      expect(result.upload).not.toBeNull();
    });
    it('applies the shared rate limit before persisting a new intent', async () => {
      const f = await fixture();
      jest
        .mocked(limiter.consume)
        .mockResolvedValueOnce({ isAllowed: false, retryAfterSeconds: 30 });
      await expect(
        evidence.presign(f.asnId, f.recordId, input(), context()),
      ).rejects.toMatchObject({
        code: 'UPLOAD.PRESIGN_RATE_LIMITED',
        details: { retryAfter: 30 },
      });
      expect(
        await owner.receiptEvidence.count({
          where: { receivingRecordId: f.recordId },
        }),
      ).toBe(0);
    });
    it('serializes the ten-photo record limit under concurrent intents', async () => {
      const f = await fixture();
      for (let n = 0; n < 9; n++)
        await evidence.presign(f.asnId, f.recordId, input(), context());
      const results = await Promise.allSettled([
        evidence.presign(f.asnId, f.recordId, input(), context()),
        evidence.presign(f.asnId, f.recordId, input(), context()),
      ]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        await owner.receiptEvidence.count({
          where: { receivingRecordId: f.recordId },
        }),
      ).toBe(10);
    });
    it('does not reissue an unverified upload URL after receiving closes', async () => {
      const f = await fixture(),
        i = input();
      await evidence.presign(f.asnId, f.recordId, i, context());
      await owner.inboundReceipt.update({
        where: { id: f.receiptId },
        data: { status: 'COMPLETED', completedAt: now },
      });
      await expect(
        evidence.presign(f.asnId, f.recordId, i, context()),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_CONFLICT' });
    });
    it('SQL rejects forged ownership/path and confirmation metadata mutation', async () => {
      const f = await fixture();
      const signed = await evidence.presign(
        f.asnId,
        f.recordId,
        input(),
        context(),
      );
      const row = await owner.receiptEvidence.findUniqueOrThrow({
        where: { id: signed.evidence.id },
      });
      await expect(
        app.withOrcaContext(context(), (tx) =>
          tx.receiptEvidence.create({
            data: {
              ...row,
              id: randomUUID(),
              operationKey: randomUUID(),
              objectKey: 'tenants/another-seller/avatar.png',
            },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        app.withOrcaContext(
          context(staff, warehouseId, 'asn_evidence.update'),
          (tx) =>
            tx.receiptEvidence.update({
              where: { id: row.id },
              data: { objectKey: 'changed.png', verifiedAt: now },
            }),
        ),
      ).rejects.toThrow();
      await evidence.confirm(
        f.asnId,
        f.recordId,
        row.id,
        context(staff, warehouseId, 'asn_evidence.update'),
      );
      await expect(
        app.withOrcaContext(
          context(staff, warehouseId, 'asn_evidence.update'),
          (tx) =>
            tx.receiptEvidence.update({
              where: { id: row.id },
              data: { verifiedAt: null },
            }),
        ),
      ).rejects.toThrow();
    });
    it('confirmation does not approve QC, alter quantities, post stock or ledger', async () => {
      const f = await fixture();
      const signed = await evidence.presign(
        f.asnId,
        f.recordId,
        input(),
        context(),
      );
      await evidence.confirm(
        f.asnId,
        f.recordId,
        signed.evidence.id,
        context(staff, warehouseId, 'asn_evidence.update'),
      );
      expect(
        await owner.receivingRecord.findUniqueOrThrow({
          where: { id: f.recordId },
        }),
      ).toMatchObject({
        receivedQty: 7,
        acceptedQty: 0,
        rejectedQty: 0,
        qcState: 'PENDING',
        approvedByPlatformUserId: null,
        evidenceKey: null,
      });
      expect(await owner.inventoryStock.count({ where: { tenantId } })).toBe(0);
      expect(
        await owner.inventoryTransaction.count({ where: { tenantId } }),
      ).toBe(0);
    });
    it('photo lock grants cannot mutate ASN or receipt state', async () => {
      const f = await fixture();
      await expect(
        app.withOrcaContext(context(), (tx) =>
          tx.inboundShipment.update({
            where: { id: f.asnId },
            data: { status: 'COMPLETED' },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        app.withOrcaContext(
          context(staff, warehouseId, 'asn_evidence.update'),
          (tx) =>
            tx.inboundReceipt.update({
              where: { id: f.receiptId },
              data: { status: 'COMPLETED' },
            }),
        ),
      ).rejects.toThrow();
      expect(
        await owner.inboundShipment.findUniqueOrThrow({
          where: { id: f.asnId },
        }),
      ).toMatchObject({ status: 'RECEIVING' });
    });
  },
);
