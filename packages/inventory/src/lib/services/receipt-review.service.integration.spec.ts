import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaClient } from '@prisma/client';
import { argon2id, hash } from 'argon2';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  isAsnReceivedEventV1,
  isAsnReceivedPayloadV1,
  type EvidenceStorage,
  type UploadRateLimiter,
} from '@orca/shared';
import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { PrismaAsnRepository } from '../repositories/prisma-asn.repository';
import { AsnArrivalService } from './asn-arrival.service';
import { ReceiptCountService } from './receipt-count.service';
import { ReceiptEvidenceService } from './receipt-evidence.service';
import { ReceiptInspectionService } from './receipt-inspection.service';
import { ReceiptDiscrepancyService } from './receipt-discrepancy.service';
import { ReceiptReviewService } from './receipt-review.service';
import { ReceiptNotificationService } from './receipt-notification.service';
import { AsnReceiptNotificationEdgeService } from './asn-receipt-notification-edge.service';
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
const connectedPort = process.env['ORCA_WF05_CONNECTED_API_PORT'];
const edgeKey = 'synthetic-wf05-runtime-integration-key-only';
const edgeTicketKey = 'synthetic-wf05-test-server-ticket-key-only';
(enabled ? describe : describe.skip)(
  'UC-41 Manager review with real restricted PostgreSQL',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      counts: ReceiptCountService,
      arrival: AsnArrivalService,
      evidence: ReceiptEvidenceService,
      inspections: ReceiptInspectionService,
      discrepancies: ReceiptDiscrepancyService,
      reviews: ReceiptReviewService,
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
      withMedia = true,
      extraProduct?: { id: string; quantity: number },
      declaredLotCode?: string,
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
          declaredLotCode,
        },
      });
      const extraLine = extraProduct
        ? await owner.inboundLine.create({
            data: {
              tenantId,
              warehouseId,
              inboundShipmentId: asn.id,
              productId: extraProduct.id,
              lineNo: 2,
              declaredQty: extraProduct.quantity,
            },
          })
        : undefined;
      const checked = await arrival.checkIn(
        asn.id,
        1,
        context(staff, warehouseId, 'asn_arrival.create'),
      );
      if (withMedia) {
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
      }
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
                  lotCode: declaredLotCode ?? `QC-${randomUUID()}`,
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
        extraLineId: extraLine?.id,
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
      reviews = new ReceiptReviewService(app, clock);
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
    it('keeps prior evidence and recounts the same unposted lot after a policy correction', async () => {
      const f = await fixture(true);
      const lot = f.lots[0]!;
      const proof = await owner.receiptEvidence.findFirstOrThrow({
        where: { receiptId: f.receiptId, verifiedAt: { not: null } },
      });
      const originalCount = await owner.receiptCount.findFirstOrThrow({
        where: { receiptId: f.receiptId, receivingRound: 1 },
      });
      const adjustment = {
        operationKey: randomUUID(),
        expectedVersion: 2,
        productId: expiryProduct,
        reason: 'Correct the duration with verified packaging evidence',
        policy: {
          trackLot: true,
          trackExpiry: true,
          manufactureRequired: true,
          shelfLifeDays: 180,
          minInboundShelfLifePct: 50,
          minOutboundDays: 28,
          nearExpiryDays: 15,
        },
        correction: {
          lotId: lot.lotId,
          lotCode: lot.lotCode,
          manufacturedOn: '2026-07-08',
          expiresOn: null,
          evidenceId: proof.id,
        },
      };
      await expect(
        reviews.adjustPolicy(f.asnId, adjustment, write(staff)),
      ).rejects.toMatchObject({ code: 'INBOUND.REVIEW_FORBIDDEN' });
      await expect(
        reviews.adjustPolicy(f.asnId, adjustment, write()),
      ).resolves.toEqual({ id: adjustment.operationKey, status: 'REINSPECT' });
      await expect(
        reviews.adjustPolicy(f.asnId, adjustment, write()),
      ).resolves.toEqual({ id: adjustment.operationKey, status: 'REINSPECT' });
      await expect(
        counts.get(f.asnId, context(staff, warehouseId, 'asn.read'), true),
      ).resolves.toMatchObject({
        receivingRound: 2,
        lines: [
          {
            shelfLifeDays: 180,
            policySource: 'APPROVED_ADJUSTMENT',
            count: null,
          },
        ],
      });
      const counted = await counts.record(
        f.asnId,
        {
          operationKey: randomUUID(),
          expectedVersion: 3,
          inboundLineId: f.lineId,
          receivedQty: 7,
          lots: [
            {
              lotCode: lot.lotCode,
              receivedQty: 7,
              manufacturedOn: '2026-07-08',
            },
          ],
        },
        context(staff, warehouseId, 'asn_count.create'),
      );
      expect(counted.lots).toMatchObject([
        { lotId: lot.lotId, expiresOn: '2027-01-04' },
      ]);
      expect(
        await owner.receiptCount.findUnique({
          where: { id: originalCount.id },
        }),
      ).toEqual(originalCount);
      expect(
        await owner.asnPolicyAdjustment.findUnique({
          where: { id: adjustment.operationKey },
        }),
      ).toMatchObject({
        lotDetails: { oldExpiresOn: '2026-10-16', newExpiresOn: '2027-01-04' },
      });
    });

    async function ready(receivedQty = 7, withMedia = true) {
      const f = await fixture(false, receivedQty, [receivedQty], withMedia);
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
    it('allows a mobile discrepancy notification only from its reporter in the source warehouse', async () => {
      const f = await ready();
      const report = await owner.inboundDiscrepancy.findFirstOrThrow({
        where: { receiptId: f.receiptId, inboundLineId: f.lineId },
      });
      const otherWarehouseStaff =
        await principals.platformUser('WAREHOUSE_STAFF');
      await principals.assignWarehouse(otherWarehouseStaff, otherWarehouse);

      const type = 'inbound.discrepancy.seller_notified';
      const eventId = randomUUID();
      const wrongActorId = randomUUID();
      const wrongWarehouseId = randomUUID();
      const publish = (id: string, actor: string, warehouse: string) =>
        app.withOrcaActor(
          {
            actorScope: 'PLATFORM',
            platformUserId: actor,
            warehouseId: warehouse,
            action: 'asn_discrepancy.create',
          },
          (tx) =>
            tx.outboxEvent.createMany({
              skipDuplicates: true,
              data: {
                id,
                type,
                aggregateType: 'inbound_discrepancy',
                aggregateId: report.id,
                tenantId,
                warehouseId: warehouse,
                ownerScope: 'TENANT',
                schemaVersion: 1,
                payload: { eventType: type, discrepancyId: report.id },
              },
            }),
        );

      await expect(
        publish(wrongActorId, otherStaff, warehouseId),
      ).rejects.toThrow();
      await expect(
        publish(wrongWarehouseId, otherWarehouseStaff, otherWarehouse),
      ).rejects.toThrow();
      await expect(publish(eventId, staff, warehouseId)).resolves.toEqual({
        count: 1,
      });
      await expect(publish(eventId, staff, warehouseId)).resolves.toEqual({
        count: 0,
      });
      await expect(
        owner.outboxEvent.findMany({
          where: { id: { in: [eventId, wrongActorId, wrongWarehouseId] } },
          select: { id: true },
        }),
      ).resolves.toEqual([{ id: eventId }]);
    });
    it('blocks approval without verified receipt media, then allows evidence saved after discrepancy reporting', async () => {
      const f = await ready(0, false);
      const before = await reviews.get(f.asnId, read());
      expect(before.canApprove).toBe(false);
      expect(before.blockers).toContainEqual({
        code: 'EVIDENCE_REQUIRED',
        inboundLineId: null,
        receivingRecordId: null,
      });
      await expect(
        reviews.decide(f.asnId, await command(f), write()),
      ).rejects.toMatchObject({ code: 'INBOUND.REVIEW_CONFLICT' });
      const intent = await evidence.presign(
        f.asnId,
        null,
        {
          operationKey: randomUUID(),
          contentType: 'image/png',
          fileSizeBytes: 68,
          sha256: 'a'.repeat(64),
          note: 'No goods received; sealed empty package',
          expectedRound: 1,
        },
        context(staff, warehouseId, 'asn_evidence.create'),
      );
      expect((await reviews.get(f.asnId, read())).canApprove).toBe(false);
      await evidence.confirm(
        f.asnId,
        null,
        intent.evidence.id,
        context(staff, warehouseId, 'asn_evidence.update'),
      );
      expect((await reviews.get(f.asnId, read())).canApprove).toBe(true);
      await expect(
        reviews.decide(f.asnId, await command(f), write()),
      ).resolves.toMatchObject({ decision: 'APPROVE' });
    });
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
    it('explains missing inspection and report prerequisites without revealing seller declarations', async () => {
      const f = await fixture();
      const partial = await reviews.get(f.asnId, read());
      expect(partial).toMatchObject({
        ready: false,
        canApprove: false,
        unreportedDiscrepancies: 1,
      });
      expect(partial.blockers).toEqual([
        {
          code: 'INSPECTION_REQUIRED',
          inboundLineId: f.lineId,
          receivingRecordId: f.recordId,
        },
        {
          code: 'DISCREPANCY_REPORT_REQUIRED',
          inboundLineId: f.lineId,
          receivingRecordId: null,
        },
      ]);
      expect(JSON.stringify(partial)).not.toMatch(
        /declaredQty|payloadHash|tenantId|objectKey/,
      );
      if (!f.recordId) throw new Error('Expected physical lot');
      await inspections.propose(
        f.asnId,
        f.recordId,
        input(),
        context(staff, warehouseId, 'asn_qc.create'),
      );
      expect((await reviews.get(f.asnId, read())).blockers).toEqual([
        {
          code: 'DISCREPANCY_REPORT_REQUIRED',
          inboundLineId: f.lineId,
          receivingRecordId: null,
        },
      ]);
      await discrepancies.report(
        f.asnId,
        {
          operationKey: randomUUID(),
          expectedVersion: 3,
          inboundLineId: f.lineId,
          discrepancyType: 'SHORT',
          reason: 'Physical shortage recorded',
        },
        context(staff, warehouseId, 'asn_discrepancy.create'),
      );
      expect(await reviews.get(f.asnId, read())).toMatchObject({
        ready: true,
        canApprove: true,
        blockers: [],
      });
    });
    it('identifies an uncounted line without fabricating a physical record', async () => {
      const asn = await owner.inboundShipment.create({
        data: {
          tenantId,
          warehouseId,
          asnCode: `READINESS-${randomUUID()}`,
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
      await arrival.checkIn(
        asn.id,
        1,
        context(staff, warehouseId, 'asn_arrival.create'),
      );
      expect(await reviews.get(asn.id, read())).toMatchObject({
        canApprove: false,
        records: [],
        blockers: expect.arrayContaining([
          {
            code: 'COUNT_REQUIRED',
            inboundLineId: line.id,
            receivingRecordId: null,
          },
        ]),
      });
    });
    it('approves actual QC once, preserves evidence and commits a pending notification intent without stock', async () => {
      const f = await ready(),
        c = await command(f);
      const physical = await owner.receivingRecord.findUniqueOrThrow({
        where: { id: f.recordId },
      });
      const proposal = await owner.receiptInspection.findMany({
        where: { receivingRecordId: f.recordId },
      });
      const result = await reviews.decide(f.asnId, c, write());
      expect(result).toMatchObject({
        decision: 'APPROVE',
        receiptVersion: 5,
        notificationState: 'PENDING',
      });
      const after = await owner.receivingRecord.findUniqueOrThrow({
        where: { id: f.recordId },
      });
      expect(after).toMatchObject({
        receivedQty: 7,
        acceptedQty: 7,
        quarantinedQty: 0,
        rejectedQty: 0,
        qcState: 'APPROVED',
        approvedByPlatformUserId: manager,
        evidenceKey: `receipt-review:${result.id}:${f.recordId}`,
      });
      expect(after.lotId).toBe(physical.lotId);
      expect(after.receivedAt).toEqual(physical.receivedAt);
      expect(
        await owner.receiptInspection.findMany({
          where: { receivingRecordId: f.recordId },
        }),
      ).toEqual(proposal);
      expect(
        await owner.inboundShipment.findUniqueOrThrow({
          where: { id: f.asnId },
        }),
      ).toMatchObject({ status: 'READY_FOR_PUTAWAY' });
      expect(
        await owner.outboxEvent.findFirstOrThrow({
          where: { aggregateId: result.id, type: 'receipt.reviewed' },
        }),
      ).toMatchObject({
        type: 'receipt.reviewed',
        status: 'PENDING',
        tenantId,
        warehouseId,
        payload: {
          reviewId: result.id,
          receiptId: f.receiptId,
          decision: 'APPROVE',
        },
      });
      expect(await owner.inventoryStock.count({ where: { tenantId } })).toBe(0);
      expect(
        await owner.inventoryTransaction.count({ where: { tenantId } }),
      ).toBe(0);
      expect((await reviews.get(f.asnId, read(staff))).items).toEqual([result]);
      expect(Object.keys(result).sort()).toEqual(
        [
          'id',
          'receiptId',
          'decision',
          'reason',
          'inspectionIds',
          'discrepancyIds',
          'receiptVersion',
          'receivingRound',
          'reviewedAt',
          'notificationState',
        ].sort(),
      );
    });
    it('publishes one received summary per approval without stock or financial effects', async () => {
      const f = await ready(),
        c = await command(f);
      const review = await reviews.decide(f.asnId, c, write());
      await reviews.decide(f.asnId, c, write());
      const notices = await owner.receiptNotification.findMany({
        where: { reviewId: review.id },
      });
      expect(notices).toHaveLength(1);
      const notice = notices[0];
      if (!notice) throw new Error('Expected physical receipt notice');
      expect(notice).toMatchObject({
        status: 'PENDING',
        recipient: null,
        claimRef: null,
        payload: {
          asnId: f.asnId,
          receiptId: f.receiptId,
          reviewId: review.id,
          receivedQty: 7,
          acceptedQty: 7,
          quarantinedQty: 0,
          rejectedQty: 0,
        },
      });
      const event = await owner.outboxEvent.findUniqueOrThrow({
        where: { id: notice.id },
      });
      expect(event).toMatchObject({
        type: 'asn.received',
        ownerScope: 'TENANT',
        tenantId,
        warehouseId,
        payload: {
          eventId: notice.id,
          eventType: 'asn.received',
          tenantId,
          warehouseId,
          payload: notice.payload,
        },
      });
      expect(await owner.inventoryStock.count({ where: { tenantId } })).toBe(0);
    });
    it('uses a restricted directory and rejects tickets after cutoff or Owner revocation', async () => {
      const f = await ready();
      const review = await reviews.decide(f.asnId, await command(f), write());
      const notice = await owner.receiptNotification.findUniqueOrThrow({
        where: { reviewId: review.id },
      });
      const delivery = new ReceiptNotificationService(app, clock);
      const cutoff = notice.createdAt.toISOString();
      const config = {
        accessKey: edgeKey,
        ticketKey: edgeTicketKey,
        eligibleFrom: cutoff,
        allowedTenantId: tenantId,
      };
      const edge = new AsnReceiptNotificationEdgeService(app, delivery, config);
      const credential = `Bearer ${edgeKey}`;
      const secondOwner = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      const selected = [seller, secondOwner].sort()[0];
      if (!selected) throw new Error('Missing fixture Owner');
      const grant = await owner.userRole.findFirstOrThrow({
        where: { userId: selected },
      });
      await owner.tenant.update({
        where: { id: tenantId },
        data: { status: 'SUSPENDED' },
      });
      try {
        const withoutContext = await app.$queryRaw<unknown[]>`
          SELECT * FROM public.orca_asn_receipt_notice_candidates(
            ${cutoff}::timestamptz, ${tenantId}::uuid, NULL, NULL
          )`;
        expect(withoutContext).toEqual([]);
        const foreign = new AsnReceiptNotificationEdgeService(app, delivery, {
          ...config,
          allowedTenantId: randomUUID(),
        });
        expect((await foreign.poll(credential)).items).toEqual([]);
        const ticketForNotice = async () => {
          const page = await edge.poll(credential);
          const item = page.items.find(({ ticket }) => {
            const payload = ticket.split('.')[0] ?? '';
            return (
              (
                JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
                  id: string;
                }
              ).id === notice.id
            );
          });
          if (!item)
            throw new Error('Expected this notice in the restricted directory');
          return item.ticket;
        };
        const initial = await ticketForNotice();
        await expect(
          foreign.claim(credential, initial, randomUUID()),
        ).rejects.toMatchObject({
          code: 'RECEIPT_NOTIFICATION.EDGE_UNAUTHENTICATED',
        });
        const laterCutoff = new AsnReceiptNotificationEdgeService(
          app,
          delivery,
          {
            ...config,
            eligibleFrom: cutoff.replace('Z', '001Z'),
          },
        );
        await expect(
          laterCutoff.claim(credential, initial, randomUUID()),
        ).rejects.toMatchObject({ code: 'RECEIPT_NOTIFICATION.NOT_FOUND' });
        await owner.userRole.deleteMany({
          where: { userId: selected, roleId: grant.roleId, tenantId },
        });
        await expect(
          edge.claim(credential, initial, randomUUID()),
        ).rejects.toMatchObject({ code: 'RECEIPT_NOTIFICATION.NOT_FOUND' });
        const replacement = await ticketForNotice();
        const recipient = selected === seller ? secondOwner : seller;
        const claimRefs = [randomUUID(), randomUUID()];
        const [edgeClaimRef, legacyClaimRef] = claimRefs;
        if (!edgeClaimRef || !legacyClaimRef)
          throw new Error('Missing claim references');
        const claims = await Promise.allSettled([
          edge.claim(credential, replacement, edgeClaimRef),
          delivery.claim(
            notice.id,
            { claimRef: legacyClaimRef },
            {
              actorScope: 'TENANT',
              tenantId,
              sellerUserId: recipient,
              action: 'asn_notification.update',
            },
          ),
        ]);
        const winners = claims.filter(
          (claim) => claim.status === 'fulfilled' && claim.value.shouldSend,
        );
        expect(winners).toHaveLength(1);
        const winner =
          claimRefs[
            claims.findIndex(
              (claim) => claim.status === 'fulfilled' && claim.value.shouldSend,
            )
          ];
        if (!winner) throw new Error('The DB did not authorize a first claim');
        expect(
          await owner.receiptNotification.findUniqueOrThrow({
            where: { id: notice.id },
          }),
        ).toMatchObject({
          recipient: `it-${recipient}@example.test`,
          claimRef: winner,
          status: 'CLAIMED',
        });
        const outcome = await edge.outcome(
          credential,
          replacement,
          winner,
          'UNKNOWN',
        );
        expect(outcome).toEqual({ status: 'UNKNOWN' });
        await expect(
          edge.outcome(credential, replacement, winner, 'UNKNOWN'),
        ).resolves.toEqual(outcome);
        await expect(
          edge.outcome(credential, replacement, winner, 'DELIVERED'),
        ).rejects.toMatchObject({
          code: 'RECEIPT_NOTIFICATION.CLAIM_CONFLICT',
        });
      } finally {
        await owner.userRole.createMany({
          data: [grant],
          skipDuplicates: true,
        });
        await owner.userRole.deleteMany({ where: { userId: secondOwner } });
        await owner.tenant.update({
          where: { id: tenantId },
          data: { status: 'ACTIVE' },
        });
      }
    });

    it('paginates a backlog with equal commit timestamps without gaps or duplicate tickets', async () => {
      for (let index = 0; index < 21; index++) {
        const receipt = await ready(10);
        await reviews.decide(receipt.asnId, await command(receipt), write());
      }
      const expected = await owner.receiptNotification.findMany({
        where: { tenantId, status: 'PENDING' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });
      const edge = new AsnReceiptNotificationEdgeService(
        app,
        new ReceiptNotificationService(app, clock),
        {
          accessKey: edgeKey,
          ticketKey: edgeTicketKey,
          eligibleFrom: now.toISOString(),
          allowedTenantId: tenantId,
        },
      );
      const credential = `Bearer ${edgeKey}`;
      const first = await edge.poll(credential);
      expect(first.items).toHaveLength(20);
      expect(first.nextCursor).toMatchObject({ id: expected[19]?.id });
      if (!first.nextCursor) throw new Error('Expected a second backlog page');
      const second = await edge.poll(credential, first.nextCursor);
      expect(second.nextCursor).toBeNull();
      const ids = [...first.items, ...second.items].map(({ ticket }) => {
        const payload = ticket.split('.')[0] ?? '';
        return (
          JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
            id: string;
          }
        ).id;
      });
      expect(ids).toEqual(expected.map(({ id }) => id));
    }, 60_000);

    (connectedPort ? it : it.skip)(
      'delivers a committed Manager approval through the local backend and n8n webhook',
      async () => {
        const port = Number(connectedPort);
        if (!Number.isInteger(port) || port <= 1024 || port > 65535)
          throw new Error('Expected a runner-owned loopback API');
        const base = `http://127.0.0.1:${port}/api/v1`;
        const password = 'Synthetic-Manager-Fixture!26';
        const managerAccount = await owner.platformUser.update({
          where: { id: manager },
          data: { passwordHash: await hash(password, { type: argon2id }) },
          select: { email: true },
        });
        const fixture = await ready();
        const input = await command(fixture);
        const login = await fetch(`${base}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: managerAccount.email, password }),
        });
        expect(login.status).toBe(200);
        const { data: session } = (await login.json()) as {
          data: { accessToken: string };
        };
        const approve = () =>
          fetch(
            `${base}/warehouses/${warehouseId}/asns/${fixture.asnId}/receiving/reviews`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${session.accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(input),
            },
          );
        const response = await approve();
        expect(response.status).toBe(200);
        const { data: review } = (await response.json()) as {
          data: { id: string };
        };
        expect((await approve()).status).toBe(200);
        const deadline = Date.now() + 20_000;
        let notice = await owner.receiptNotification.findUniqueOrThrow({
          where: { reviewId: review.id },
        });
        while (notice.status === 'PENDING' || notice.status === 'CLAIMED') {
          if (Date.now() >= deadline) break;
          await delay(100);
          notice = await owner.receiptNotification.findUniqueOrThrow({
            where: { reviewId: review.id },
          });
        }
        expect(notice).toMatchObject({
          status: 'DELIVERED',
          recipient: `it-${seller}@example.test`,
        });
        expect(notice.payload).toMatchObject({
          asnId: fixture.asnId,
          receivedQty: 7,
          acceptedQty: 7,
        });
        expect(
          await owner.receiptNotification.count({
            where: { reviewId: review.id },
          }),
        ).toBe(1);
        expect(await owner.inventoryStock.count({ where: { tenantId } })).toBe(
          0,
        );
      },
    );
    it('rejects fabricated received events and notices for an already committed review', async () => {
      const f = await ready();
      const review = await reviews.decide(f.asnId, await command(f), write());
      const notice = await owner.receiptNotification.findUniqueOrThrow({
        where: { reviewId: review.id },
      });
      const original = await owner.outboxEvent.findUniqueOrThrow({
        where: { id: notice.id },
      });
      const sourcePayload: unknown = original.payload;
      const noticePayload: unknown = notice.payload;
      if (
        !isAsnReceivedEventV1(sourcePayload) ||
        !isAsnReceivedPayloadV1(noticePayload)
      )
        throw new Error('Expected valid approved source evidence');
      const forgedId = randomUUID();
      const forgedPayload = {
        ...sourcePayload,
        eventId: forgedId,
        payload: { ...sourcePayload.payload },
      };
      const physicalPayload = { ...noticePayload };
      await expect(
        app.withOrcaContext(write(), (tx) =>
          tx.outboxEvent.createMany({
            data: [
              {
                id: forgedId,
                tenantId,
                warehouseId,
                ownerScope: 'TENANT',
                aggregateType: 'receipt_review',
                aggregateId: review.id,
                type: 'asn.received',
                schemaVersion: 1,
                payload: forgedPayload,
              },
            ],
          }),
        ),
      ).rejects.toThrow('source-backed notification');
      await expect(
        app.withOrcaContext(write(), (tx) =>
          tx.receiptNotification.createMany({
            data: [
              {
                id: forgedId,
                tenantId,
                warehouseId,
                reviewId: review.id,
                payload: physicalPayload,
                createdAt: now,
                updatedAt: now,
              },
            ],
          }),
        ),
      ).rejects.toThrow('current approved physical evidence');
      expect(
        await owner.outboxEvent.findUnique({ where: { id: forgedId } }),
      ).toBeNull();
      expect(
        await owner.receiptNotification.count({
          where: { reviewId: review.id },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.findUnique({ where: { id: notice.id } }),
      ).toEqual(original);
    });
    it('allows only one claim and never authorizes a resend on exact replay', async () => {
      const f = await ready();
      const review = await reviews.decide(f.asnId, await command(f), write());
      const notice = await owner.receiptNotification.findUniqueOrThrow({
        where: { reviewId: review.id },
      });
      const delivery = new ReceiptNotificationService(app, clock);
      const sellerContext: OrcaRlsContext = {
        actorScope: 'TENANT',
        sellerUserId: seller,
        tenantId,
        action: 'asn_notification.update',
      };
      const claimRef = randomUUID();
      const outcomes = await Promise.allSettled([
        delivery.claim(notice.id, { claimRef }, sellerContext),
        delivery.claim(notice.id, { claimRef: randomUUID() }, sellerContext),
      ]);
      const winner = outcomes.find((result) => result.status === 'fulfilled');
      expect(
        outcomes.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        outcomes.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);
      if (!winner || winner.status !== 'fulfilled' || !winner.value.claimRef)
        throw new Error('Expected unique notice claim');
      expect(winner.value).toMatchObject({
        shouldSend: true,
        recipient: `it-${seller}@example.test`,
      });
      const replay = await delivery.claim(
        notice.id,
        { claimRef: winner.value.claimRef },
        sellerContext,
      );
      expect(replay).toMatchObject({ shouldSend: false, status: 'CLAIMED' });
      const result = await delivery.outcome(
        notice.id,
        { claimRef: winner.value.claimRef, status: 'DELIVERED' },
        sellerContext,
      );
      expect(
        await delivery.outcome(
          notice.id,
          { claimRef: winner.value.claimRef, status: 'DELIVERED' },
          sellerContext,
        ),
      ).toEqual(result);
      await expect(
        delivery.outcome(
          notice.id,
          { claimRef: winner.value.claimRef, status: 'UNKNOWN' },
          sellerContext,
        ),
      ).rejects.toMatchObject({ code: 'RECEIPT_NOTIFICATION.CLAIM_CONFLICT' });
      expect(
        (
          await delivery.pending({
            ...sellerContext,
            action: 'asn_notification.read',
          })
        ).items.some((row) => row.id === notice.id),
      ).toBe(false);
    });
    it('hides notices from Seller Staff, another seller and revoked Owner roles', async () => {
      const f = await ready(),
        review = await reviews.decide(f.asnId, await command(f), write());
      const notice = await owner.receiptNotification.findUniqueOrThrow({
        where: { reviewId: review.id },
      });
      const delivery = new ReceiptNotificationService(app, clock);
      const staffId = await principals.sellerUser(tenantId, 'SELLER_STAFF');
      const reader = (id: string): OrcaRlsContext => ({
        actorScope: 'TENANT',
        sellerUserId: id,
        tenantId,
        action: 'asn_notification.read',
      });
      await expect(
        delivery.get(notice.id, reader(staffId)),
      ).rejects.toMatchObject({ code: 'RECEIPT_NOTIFICATION.NOT_FOUND' });
      expect((await delivery.pending(reader(staffId))).items).toEqual([]);
      const otherTenant = randomUUID();
      await owner.tenant.create({
        data: {
          id: otherTenant,
          name: 'Other notice seller',
          slug: otherTenant,
        },
      });
      const otherOwner = await principals.sellerUser(
        otherTenant,
        'SELLER_OWNER',
      );
      await expect(
        delivery.get(notice.id, {
          ...reader(otherOwner),
          tenantId: otherTenant,
        }),
      ).rejects.toMatchObject({ code: 'RECEIPT_NOTIFICATION.NOT_FOUND' });
      const revoked = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      await owner.userRole.deleteMany({ where: { userId: revoked } });
      await expect(
        delivery.get(notice.id, reader(revoked)),
      ).rejects.toMatchObject({ code: 'RECEIPT_NOTIFICATION.NOT_FOUND' });
    });
    it('preserves uncertain provider outcomes and immutable recipient evidence', async () => {
      const f = await ready(),
        review = await reviews.decide(f.asnId, await command(f), write());
      const notice = await owner.receiptNotification.findUniqueOrThrow({
        where: { reviewId: review.id },
      });
      const delivery = new ReceiptNotificationService(app, clock);
      const ctx: OrcaRlsContext = {
        actorScope: 'TENANT',
        sellerUserId: seller,
        tenantId,
        action: 'asn_notification.update',
      };
      const claimRef = randomUUID();
      await delivery.claim(notice.id, { claimRef }, ctx);
      expect(
        await delivery.outcome(notice.id, { claimRef, status: 'UNKNOWN' }, ctx),
      ).toMatchObject({ status: 'UNKNOWN' });
      expect(await delivery.claim(notice.id, { claimRef }, ctx)).toMatchObject({
        shouldSend: false,
      });
      await expect(
        app.withOrcaContext(ctx, (tx) =>
          tx.receiptNotification.update({
            where: { id: notice.id },
            data: { recipient: 'attacker@example.test', status: 'PENDING' },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        owner.receiptNotification.update({
          where: { id: notice.id },
          data: { payload: {} },
        }),
      ).rejects.toThrow();
      expect(
        await owner.receiptNotification.findUniqueOrThrow({
          where: { id: notice.id },
        }),
      ).toMatchObject({
        status: 'UNKNOWN',
        recipient: `it-${seller}@example.test`,
      });
    });
    it('starts a new round on return and requires new evidence, recount and QC while preserving history', async () => {
      const f = await ready(),
        returnCommand = await command(f, 'RETURN'),
        returned = await reviews.decide(f.asnId, returnCommand, write());
      expect(await reviews.decide(f.asnId, returnCommand, write())).toEqual(
        returned,
      );
      if (!f.recordId) throw new Error('Expected original counted lot');
      const state = await counts.get(
        f.asnId,
        context(staff, warehouseId, 'asn.read'),
      );
      expect(state).toMatchObject({
        receivingRound: 2,
        lastReview: { decision: 'RETURN', reason: returned.reason },
        lines: [{ count: null }],
      });
      expect(
        (
          await evidence.list(
            f.asnId,
            null,
            context(staff, warehouseId, 'asn_evidence.read'),
          )
        ).items,
      ).toEqual([]);
      expect(
        await discrepancies.get(
          f.asnId,
          context(staff, warehouseId, 'asn_discrepancy.read'),
        ),
      ).toMatchObject({ ready: false, items: [] });
      const pending = await reviews.get(f.asnId, read());
      expect(pending).toMatchObject({
        receivingRound: 2,
        ready: false,
        canApprove: false,
        records: [],
        inspectionIds: [],
        discrepancyIds: [],
      });
      expect(pending.blockers.map((b) => b.code)).toEqual(
        expect.arrayContaining(['COUNT_REQUIRED', 'EVIDENCE_REQUIRED']),
      );
      await expect(
        inspections.propose(
          f.asnId,
          f.recordId,
          { ...input(), expectedVersion: returned.receiptVersion },
          context(staff, warehouseId, 'asn_qc.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.QC_CONFLICT' });
      const old = await owner.receiptInspection.findFirstOrThrow({
        where: { receivingRecordId: f.recordId },
      });
      await expect(
        app.withOrcaContext(
          context(staff, warehouseId, 'asn_qc.create'),
          (tx) =>
            tx.receiptInspection.create({
              data: {
                ...old,
                id: randomUUID(),
                operationKey: randomUUID(),
                inspectionVersion: 2,
                receiptVersion: returned.receiptVersion + 1,
              },
            }),
        ),
      ).rejects.toThrow();
      await expect(
        evidence.presign(
          f.asnId,
          null,
          {
            operationKey: randomUUID(),
            expectedRound: 1,
            contentType: 'image/png',
            fileSizeBytes: 68,
            sha256: 'a'.repeat(64),
          },
          context(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.EVIDENCE_CONFLICT' });
      const firstLot = f.lots[0];
      if (!firstLot) throw new Error('Expected counted lot');
      const recounted = await counts.record(
        f.asnId,
        {
          operationKey: randomUUID(),
          expectedVersion: returned.receiptVersion,
          inboundLineId: f.lineId,
          receivedQty: 10,
          lots: [{ lotCode: firstLot.lotCode, receivedQty: 10 }],
        },
        context(staff, warehouseId, 'asn_count.create'),
      );
      const nextLot = recounted.lots[0];
      if (!nextLot) throw new Error('Expected recounted lot');
      const nextRecord = nextLot.recordId;
      expect(nextRecord).not.toBe(f.recordId);
      expect(
        await new PrismaAsnRepository(app).get(
          f.asnId,
          context(staff, warehouseId, 'asn.read'),
        ),
      ).toMatchObject({
        reinspectionRequired: true,
        lines: [{ receivedQty: 10 }],
        discrepancyIds: [],
      });
      await inspections.propose(
        f.asnId,
        nextRecord,
        {
          ...input(),
          expectedVersion: returned.receiptVersion + 1,
          acceptedQty: 10,
        },
        context(staff, warehouseId, 'asn_qc.create'),
      );
      expect(await reviews.get(f.asnId, read())).toMatchObject({
        ready: true,
        canApprove: false,
        discrepancyIds: [],
        blockers: [
          {
            code: 'EVIDENCE_REQUIRED',
            inboundLineId: null,
            receivingRecordId: null,
          },
        ],
      });
      const media = await evidence.presign(
        f.asnId,
        null,
        {
          operationKey: randomUUID(),
          expectedRound: 2,
          contentType: 'image/png',
          fileSizeBytes: 68,
          sha256: 'a'.repeat(64),
        },
        context(),
      );
      await evidence.confirm(
        f.asnId,
        null,
        media.evidence.id,
        context(staff, warehouseId, 'asn_evidence.update'),
      );
      expect(
        await reviews.decide(f.asnId, await command(f), write()),
      ).toMatchObject({
        decision: 'APPROVE',
        receivingRound: 2,
        receiptVersion: returned.receiptVersion + 3,
      });
      const sellerSummary = await new PrismaAsnRepository(app).get(f.asnId, {
        actorScope: 'TENANT',
        sellerUserId: seller,
        tenantId,
        action: 'asn.read',
      });
      expect(sellerSummary).toMatchObject({ lines: [{ receivedQty: 10 }] });
      expect(sellerSummary).not.toHaveProperty('reinspectionRequired');
      expect(
        await owner.receiptCount.findMany({
          where: { receiptId: f.receiptId },
          orderBy: { receivingRound: 'asc' },
        }),
      ).toMatchObject([
        { receivingRound: 1, receivedQty: 7 },
        { receivingRound: 2, receivedQty: 10 },
      ]);
      expect(
        await owner.receiptInspection.count({
          where: { receivingRecordId: f.recordId },
        }),
      ).toBe(1);
      expect(
        await owner.receiptReview.count({ where: { receiptId: f.receiptId } }),
      ).toBe(2);
      expect(
        await owner.receiptNotification.count({
          where: { reviewId: returned.id },
        }),
      ).toBe(0);
    });
    it('requires a fresh zero count and shortage report after a zero-receipt return', async () => {
      const f = await ready(0),
        returned = await reviews.decide(
          f.asnId,
          await command(f, 'RETURN'),
          write(),
        );
      expect(
        await counts.get(f.asnId, context(staff, warehouseId, 'asn.read')),
      ).toMatchObject({ lines: [{ count: null }] });
      expect(await reviews.get(f.asnId, read())).toMatchObject({
        ready: false,
        canApprove: false,
      });
      const next = await counts.record(
        f.asnId,
        {
          operationKey: randomUUID(),
          expectedVersion: returned.receiptVersion,
          inboundLineId: f.lineId,
          receivedQty: 0,
          lots: [],
        },
        context(staff, warehouseId, 'asn_count.create'),
      );
      const reports = await discrepancies.get(
        f.asnId,
        context(staff, warehouseId, 'asn_discrepancy.read'),
      );
      expect(reports).toMatchObject({
        ready: true,
        items: [],
        lines: [
          { receivedQty: 0, variance: { discrepancyType: 'SHORT', qty: 10 } },
        ],
      });
      expect(
        (await reviews.get(f.asnId, read())).blockers.map((b) => b.code),
      ).toEqual(
        expect.arrayContaining([
          'EVIDENCE_REQUIRED',
          'DISCREPANCY_REPORT_REQUIRED',
        ]),
      );
      await discrepancies.report(
        f.asnId,
        {
          operationKey: randomUUID(),
          expectedVersion: next.receiptVersion,
          inboundLineId: f.lineId,
          discrepancyType: 'SHORT',
          reason: 'Confirmed empty package in the new round',
        },
        context(staff, warehouseId, 'asn_discrepancy.create'),
      );
      expect(
        await owner.inboundDiscrepancy.count({
          where: { receiptId: f.receiptId },
        }),
      ).toBe(2);
      expect(
        (
          await discrepancies.get(
            f.asnId,
            context(staff, warehouseId, 'asn_discrepancy.read'),
          )
        ).items,
      ).toHaveLength(1);
    });
    it('replays the exact actor and evidence after a lost response, rejects changed intent or actor', async () => {
      const f = await ready(),
        c = await command(f),
        first = await reviews.decide(f.asnId, c, write());
      expect(
        await reviews.decide(f.asnId, { ...c, expectedVersion: 99 }, write()),
      ).toEqual(first);
      await expect(
        reviews.decide(f.asnId, { ...c, reason: 'Changed decision' }, write()),
      ).rejects.toMatchObject({ code: 'INBOUND.REVIEW_CONFLICT' });
      const secondManager = await principals.platformUser('WAREHOUSE_MANAGER');
      await principals.assignWarehouse(secondManager, warehouseId);
      await expect(
        reviews.decide(f.asnId, c, write(secondManager)),
      ).rejects.toMatchObject({ code: 'INBOUND.REVIEW_CONFLICT' });
      expect(
        await owner.receiptReview.count({ where: { receiptId: f.receiptId } }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { type: 'receipt.reviewed', aggregateId: first.id },
        }),
      ).toBe(1);
    });
    it('serializes duplicate and competing decisions with one approval effect', async () => {
      const f = await ready(),
        c = await command(f);
      const same = await Promise.all([
        reviews.decide(f.asnId, c, write()),
        reviews.decide(f.asnId, c, write()),
      ]);
      expect(same[0]).toEqual(same[1]);
      const next = await ready(),
        a = await command(next),
        b = { ...a, operationKey: randomUUID(), decision: 'RETURN' as const };
      const race = await Promise.allSettled([
        reviews.decide(next.asnId, a, write()),
        reviews.decide(next.asnId, b, write()),
      ]);
      expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        await owner.receiptReview.count({
          where: { receiptId: next.receiptId },
        }),
      ).toBe(1);
    });
    it('requires current complete evidence and all variance reports before approval', async () => {
      const f = await fixture();
      const c = await command(f);
      await expect(reviews.decide(f.asnId, c, write())).rejects.toMatchObject({
        code: 'INBOUND.REVIEW_CONFLICT',
      });
      await inspections.propose(
        f.asnId,
        f.recordId!,
        input(),
        context(staff, warehouseId, 'asn_qc.create'),
      );
      expect((await reviews.get(f.asnId, read())).canApprove).toBe(false);
      await expect(
        reviews.decide(f.asnId, await command(f), write()),
      ).rejects.toMatchObject({ code: 'INBOUND.REVIEW_CONFLICT' });
      const full = await ready(),
        current = await command(full);
      for (const invalid of [
        { expectedVersion: current.expectedVersion - 1 },
        { inspectionIds: [] },
        { discrepancyIds: [] },
        { inspectionIds: [randomUUID()] },
      ])
        await expect(
          reviews.decide(full.asnId, { ...current, ...invalid }, write()),
        ).rejects.toMatchObject({ code: 'INBOUND.REVIEW_CONFLICT' });
      expect(
        await owner.receiptReview.count({
          where: { receiptId: full.receiptId },
        }),
      ).toBe(0);
    });
    it('supports explicit zero count and exact count without inventing lot evidence', async () => {
      for (const qty of [0, 10]) {
        const f = await ready(qty),
          result = await reviews.decide(f.asnId, await command(f), write());
        expect(result.decision).toBe('APPROVE');
        expect(
          await owner.receiptNotification.findUniqueOrThrow({
            where: { reviewId: result.id },
          }),
        ).toMatchObject({
          payload: {
            receivedQty: qty,
            acceptedQty: qty,
            quarantinedQty: 0,
            rejectedQty: 0,
          },
        });
        expect(
          await owner.receivingRecord.count({
            where: { receiptId: f.receiptId },
          }),
        ).toBe(qty === 0 ? 0 : 1);
      }
    });
    it.each([0, 7, 10])(
      'lets assigned Staff close a receipt of %i units with verified video',
      async (qty) => {
        const f = await ready(qty);
        const input = await command(f);
        const finalize = context(staff, warehouseId, 'asn_review.update');
        await expect(
          reviews.finalize(f.asnId, input, finalize),
        ).rejects.toMatchObject({
          code: 'INBOUND.REVIEW_CONFLICT',
        });
        expect((await reviews.get(f.asnId, read(staff))).hasVerifiedVideo).toBe(
          false,
        );
        const { evidence: video } = await evidence.presign(
          f.asnId,
          null,
          {
            operationKey: randomUUID(),
            expectedRound: 1,
            contentType: 'video/mp4',
            fileSizeBytes: 1024,
            sha256: 'b'.repeat(64),
          },
          context(staff, warehouseId, 'asn_evidence.create'),
        );
        await evidence.confirm(
          f.asnId,
          null,
          video.id,
          context(staff, warehouseId, 'asn_evidence.update'),
        );
        await expect(
          reviews.finalize(f.asnId, { ...input, decision: 'RETURN' }, finalize),
        ).rejects.toMatchObject({ code: 'INBOUND.REVIEW_INVALID' });
        await expect(
          reviews.finalize(
            f.asnId,
            input,
            context(otherStaff, otherWarehouse, 'asn_review.update'),
          ),
        ).rejects.toThrow();
        const current = await command(f);
        const result = await reviews.finalize(f.asnId, current, finalize);
        expect(await reviews.finalize(f.asnId, current, finalize)).toEqual(
          result,
        );
        expect(await reviews.get(f.asnId, read(manager))).toMatchObject({
          asnStatus: qty ? 'READY_FOR_PUTAWAY' : 'COMPLETED',
          status: qty ? 'APPROVED' : 'COMPLETED',
          items: [result],
        });
        expect(
          await owner.receiptNotification.count({
            where: { reviewId: result.id },
          }),
        ).toBe(1);
        expect(
          await owner.inventoryTransaction.count({
            where: {
              refType: 'receiving_record',
              refId: { in: f.lots.map((lot) => lot.recordId) },
            },
          }),
        ).toBe(0);
      },
    );
    it('lets assigned Staff approve one matching packaging lot and records one decision on concurrent replay', async () => {
      const lotCode = `MATCH-${randomUUID()}`;
      const f = await fixture(false, 10, [10], false, undefined, lotCode);
      const lot = f.lots[0];
      if (!lot) throw new Error('Expected a physical lot');
      expect(lot).toMatchObject({
        lotCode,
        lotCodeSource: 'PACKAGING',
        lotStatus: 'SELLABLE',
        receivedQty: 10,
      });

      const { evidence: video } = await evidence.presign(
        f.asnId,
        null,
        {
          operationKey: randomUUID(),
          expectedRound: 1,
          contentType: 'video/mp4',
          fileSizeBytes: 1024,
          sha256: 'b'.repeat(64),
        },
        context(staff, warehouseId, 'asn_evidence.create'),
      );
      await evidence.confirm(
        f.asnId,
        null,
        video.id,
        context(staff, warehouseId, 'asn_evidence.update'),
      );
      await inspections.propose(
        f.asnId,
        lot.recordId,
        { ...input(), acceptedQty: 10 },
        context(staff, warehouseId, 'asn_qc.create'),
      );
      const current = await command(f);
      const finalize = context(staff, warehouseId, 'asn_review.update');
      const [decision, replay] = await Promise.all([
        reviews.finalize(f.asnId, current, finalize),
        reviews.finalize(f.asnId, current, finalize),
      ]);

      expect(replay).toEqual(decision);
      expect(await reviews.get(f.asnId, read(manager))).toMatchObject({
        asnStatus: 'READY_FOR_PUTAWAY',
        status: 'APPROVED',
        items: [decision],
      });
      expect(
        await owner.receiptReview.findMany({
          where: { receiptId: f.receiptId },
          select: { reviewedByPlatformUserId: true },
        }),
      ).toEqual([{ reviewedByPlatformUserId: staff }]);
    });

    it('finalizes two counted SKUs with one verified video shared by the receipt', async () => {
      const shipment = await fixture(false, 10, [10], false, {
        id: expiryProduct,
        quantity: 4,
      });
      if (!shipment.extraLineId || !shipment.recordId) {
        throw new Error(
          'Expected two shipment lines and the first physical count',
        );
      }
      const { evidence: video } = await evidence.presign(
        shipment.asnId,
        null,
        {
          operationKey: randomUUID(),
          expectedRound: 1,
          contentType: 'video/mp4',
          fileSizeBytes: 1024,
          sha256: 'b'.repeat(64),
        },
        context(staff, warehouseId, 'asn_evidence.create'),
      );
      await evidence.confirm(
        shipment.asnId,
        null,
        video.id,
        context(staff, warehouseId, 'asn_evidence.update'),
      );
      await inspections.propose(
        shipment.asnId,
        shipment.recordId,
        { ...input(), acceptedQty: 10 },
        context(staff, warehouseId, 'asn_qc.create'),
      );
      const partial = await reviews.get(shipment.asnId, read(staff));
      expect(partial).toMatchObject({
        hasVerifiedVideo: true,
        canApprove: false,
        blockers: expect.arrayContaining([
          {
            code: 'COUNT_REQUIRED',
            inboundLineId: shipment.extraLineId,
            receivingRecordId: null,
          },
        ]),
      });
      const secondCount = await counts.record(
        shipment.asnId,
        {
          operationKey: randomUUID(),
          expectedVersion: partial.receiptVersion,
          inboundLineId: shipment.extraLineId,
          receivedQty: 4,
          lots: [
            {
              lotCode: `SECOND-${randomUUID()}`,
              receivedQty: 4,
              manufacturedOn: '2026-10-01',
              expiresOn: '2027-01-09',
            },
          ],
        },
        context(staff, warehouseId, 'asn_count.create'),
      );
      const secondLot = secondCount.lots[0];
      if (!secondLot)
        throw new Error('Expected counted lot for the second SKU');
      await inspections.propose(
        shipment.asnId,
        secondLot.recordId,
        {
          ...input(),
          acceptedQty: 4,
          expectedVersion: secondCount.receiptVersion,
        },
        context(staff, warehouseId, 'asn_qc.create'),
      );
      const complete = await counts.get(
        shipment.asnId,
        context(staff, warehouseId, 'asn.read'),
      );
      expect(
        complete.lines.map((line) => [line.id, line.count?.receivedQty]),
      ).toEqual([
        [shipment.lineId, 10],
        [shipment.extraLineId, 4],
      ]);
      const saved = await reviews.finalize(
        shipment.asnId,
        await command(shipment),
        context(staff, warehouseId, 'asn_review.update'),
      );
      expect(saved.inspectionIds).toHaveLength(2);
      expect(
        await owner.receiptEvidence.count({
          where: {
            receiptId: shipment.receiptId,
            verifiedAt: { not: null },
            deletedAt: null,
          },
        }),
      ).toBe(1);
      expect(
        await owner.receiptNotification.findUniqueOrThrow({
          where: { reviewId: saved.id },
        }),
      ).toMatchObject({ payload: { receivedQty: 14, acceptedQty: 14 } });
      expect(await reviews.get(shipment.asnId, read(staff))).toMatchObject({
        asnStatus: 'READY_FOR_PUTAWAY',
        status: 'APPROVED',
      });
    });
    it('denies Staff and unrelated roles, mixed identity, foreign warehouse and live assignment revocation', async () => {
      const f = await ready(),
        c = await command(f);
      for (const actor of [
        staff,
        await principals.platformUser('ORCA_ADMIN'),
        await principals.platformUser('OPS_DISPATCHER'),
      ])
        await expect(
          reviews.decide(f.asnId, c, write(actor)),
        ).rejects.toThrow();
      await expect(
        reviews.get(f.asnId, read(manager, otherWarehouse)),
      ).rejects.toThrow();
      await expect(
        reviews.decide(f.asnId, c, { ...write(), tenantId }),
      ).rejects.toMatchObject({ code: 'INBOUND.REVIEW_FORBIDDEN' });
      await owner.platformUserWarehouse.deleteMany({
        where: { platformUserId: manager, warehouseId },
      });
      try {
        await expect(reviews.decide(f.asnId, c, write())).rejects.toThrow();
      } finally {
        await principals.assignWarehouse(manager, warehouseId);
      }
      expect(
        await owner.receiptReview.count({ where: { receiptId: f.receiptId } }),
      ).toBe(0);
    });
    it('keeps Manager decisions immutable even through owner maintenance connections', async () => {
      const f = await ready(),
        result = await reviews.decide(f.asnId, await command(f), write());
      await expect(
        owner.receiptReview.update({
          where: { id: result.id },
          data: { reason: 'Rewrite' },
        }),
      ).rejects.toThrow();
      await expect(
        owner.receiptReview.delete({ where: { id: result.id } }),
      ).rejects.toThrow();
      await expect(
        owner.receivingRecord.update({
          where: { id: f.recordId },
          data: { acceptedQty: 1, quarantinedQty: 6 },
        }),
      ).rejects.toThrow();
    });
    it('approves the verified mixed damage disposition without changing count, photos or QC proposals', async () => {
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
          acceptedQty: 3,
          quarantinedQty: 2,
          rejectedQty: 2,
          reasonCode: 'DAMAGED',
          reason: 'Crushed cartons',
          photoIds: [photo.evidence.id],
        },
        context(staff, warehouseId, 'asn_qc.create'),
      );
      for (const [discrepancyType, expectedVersion] of [
        ['SHORT', 3],
        ['DAMAGED', 4],
      ] as const)
        await discrepancies.report(
          f.asnId,
          {
            operationKey: randomUUID(),
            expectedVersion,
            inboundLineId: f.lineId,
            discrepancyType,
            reason: 'Verified receiving exception',
            ...(discrepancyType === 'DAMAGED'
              ? { receivingRecordId: f.recordId }
              : {}),
          },
          context(staff, warehouseId, 'asn_discrepancy.create'),
        );
      const originalPhoto = await owner.receiptEvidence.findUniqueOrThrow({
        where: { id: photo.evidence.id },
      });
      const result = await reviews.decide(f.asnId, await command(f), write());
      expect(result.discrepancyIds).toHaveLength(2);
      expect(
        await owner.receiptNotification.findUniqueOrThrow({
          where: { reviewId: result.id },
        }),
      ).toMatchObject({
        payload: {
          receivedQty: 7,
          acceptedQty: 3,
          quarantinedQty: 2,
          rejectedQty: 2,
        },
      });
      expect(
        await owner.receivingRecord.findUniqueOrThrow({
          where: { id: f.recordId },
        }),
      ).toMatchObject({
        receivedQty: 7,
        acceptedQty: 3,
        quarantinedQty: 2,
        rejectedQty: 2,
        qcState: 'APPROVED',
      });
      expect(
        await owner.receiptEvidence.findUniqueOrThrow({
          where: { id: photo.evidence.id },
        }),
      ).toEqual(originalPhoto);
      expect(
        await owner.qCResult.findMany({
          where: { receivingRecordId: f.recordId },
        }),
      ).toHaveLength(3);
    });
    it('rejects acceptance after the lot becomes blocked and allows returning the evidence', async () => {
      const f = await ready();
      const record = await owner.receivingRecord.findUniqueOrThrow({
        where: { id: f.recordId },
      });
      await owner.productLot.update({
        where: { id: record.lotId },
        data: { status: 'QUARANTINE' },
      });
      await expect(
        reviews.decide(f.asnId, await command(f), write()),
      ).rejects.toMatchObject({ code: 'INBOUND.REVIEW_CONFLICT' });
      expect(
        await reviews.decide(f.asnId, await command(f, 'RETURN'), write()),
      ).toMatchObject({ decision: 'RETURN' });
    });
    it('rolls back a raw decision without dispositions, parent revisions or its notification intent', async () => {
      const f = await ready(),
        c = await command(f);
      await expect(
        app.withOrcaContext(write(), async (tx) => {
          await tx.receiptReview.create({
            data: {
              id: randomUUID(),
              tenantId,
              warehouseId,
              receiptId: f.receiptId,
              operationKey: c.operationKey,
              payloadHash: 'a'.repeat(64),
              decision: 'APPROVE',
              reason: c.reason,
              inspectionIds: [...c.inspectionIds],
              discrepancyIds: [...c.discrepancyIds],
              receiptVersion: c.expectedVersion + 1,
              reviewedByPlatformUserId: manager,
              reviewedAt: now,
              notificationEventId: randomUUID(),
            },
          });
        }),
      ).rejects.toThrow();
      expect(
        await owner.receiptReview.count({ where: { receiptId: f.receiptId } }),
      ).toBe(0);
      expect(
        await owner.receivingRecord.findUniqueOrThrow({
          where: { id: f.recordId },
        }),
      ).toMatchObject({
        qcState: 'REVIEW_REQUIRED',
        approvedByPlatformUserId: null,
      });
      await expect(
        app.withOrcaContext(write(), (tx) =>
          tx.receivingRecord.update({
            where: { id: f.recordId },
            data: {
              acceptedQty: 7,
              qcState: 'APPROVED',
              approvedByPlatformUserId: manager,
              evidenceKey: 'fabricated',
            },
          }),
        ),
      ).rejects.toThrow();
    });
  },
);
