import {
  CANONICAL_IDS,
  COLLECTIONS,
  createTestApp,
  makeCanonicalActor,
  makeCanonicalReceipt,
  makeCanonicalVideoEvidence,
  seedCanonicalMobileInboundScenario,
  type SubmitMobileCountDto,
} from '../../src/lib/mobile-inbound/shared';
import {
  C05_CONTROLLERS,
  C05_PROVIDERS,
  C05_ROUTES,
  CountDiscrepancyController,
} from '../../src/lib/mobile-inbound/features/count-discrepancy';

const SUBMIT_OPERATION_KEY = '55555555-5555-4555-8555-555555555555';
const OTHER_ASN_ID = '00000500-0000-4000-8000-000000000099';
const OTHER_RECEIPT_ID = '00000520-0000-4000-8000-000000000002';
const OTHER_EVIDENCE_ID = '00000530-0000-4000-8000-000000000002';
const UNKNOWN_LINE_ID = '00000510-0000-4000-8000-000000000099';
const NOW = '2026-11-15T10:00:00.000Z';

function createSubject() {
  const app = createTestApp({
    controllers: C05_CONTROLLERS,
    providers: C05_PROVIDERS,
  });
  return {
    app,
    controller: app.get(CountDiscrepancyController),
    actor: makeCanonicalActor(),
    warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
  };
}

type SubjectApp = ReturnType<typeof createSubject>['app'];

async function seedReadyToCount(
  app: SubjectApp,
  options?: { readonly multiLine?: boolean },
) {
  const seeded = await seedCanonicalMobileInboundScenario(
    app.persistence,
    options,
  );
  await app.persistence
    .collection(COLLECTIONS.INBOUND_RECEIPTS)
    .insert(makeCanonicalReceipt());
  await app.persistence
    .collection(COLLECTIONS.RECEIPT_EVIDENCE)
    .insert(makeCanonicalVideoEvidence());
  return seeded;
}

function makeSubmitInput(
  overrides?: Partial<SubmitMobileCountDto>,
): SubmitMobileCountDto {
  return {
    operationKey: SUBMIT_OPERATION_KEY,
    expectedReceiptVersion: 1,
    videoEvidenceId: CANONICAL_IDS.VIDEO_EVIDENCE_ID,
    outcome: 'MATCHED',
    lines: [
      {
        inboundLineId: CANONICAL_IDS.LINE_1_ID,
        actualReceivedQty: 800,
      },
    ],
    ...overrides,
  };
}

async function readCountDocuments(app: SubjectApp) {
  const counts = await app.persistence
    .collection(COLLECTIONS.RECEIPT_COUNTS)
    .findMany(() => true);
  const records = await app.persistence
    .collection(COLLECTIONS.RECEIVING_RECORDS)
    .findMany(() => true);
  const discrepancies = await app.persistence
    .collection(COLLECTIONS.INBOUND_DISCREPANCIES)
    .findMany(() => true);
  const outbox = await app.persistence
    .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
    .findMany(() => true);
  return { counts, records, discrepancies, outbox };
}

async function findReceipt(app: SubjectApp) {
  return app.persistence
    .collection(COLLECTIONS.INBOUND_RECEIPTS)
    .findById(CANONICAL_IDS.RECEIPT_ID);
}

async function expectNoCountDocuments(app: SubjectApp): Promise<void> {
  const { counts, records, discrepancies, outbox } =
    await readCountDocuments(app);
  expect(counts).toHaveLength(0);
  expect(records).toHaveLength(0);
  expect(discrepancies).toHaveLength(0);
  expect(outbox).toHaveLength(0);
}

describe('CountDiscrepancyController.submitCount', () => {
  describe('MATCHED outcome', () => {
    it('records matched counts and marks the receipt COUNTED without notifying the seller', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      const result = await controller.submitCount(
        actor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        makeSubmitInput(),
      );

      expect(result).toMatchObject({
        asnId: CANONICAL_IDS.ASN_ID,
        receiptId: CANONICAL_IDS.RECEIPT_ID,
        receiptVersion: 2,
        outcome: 'MATCHED',
        receiptStatus: 'COUNTED',
        videoEvidenceId: CANONICAL_IDS.VIDEO_EVIDENCE_ID,
        sellerNotified: false,
        countedByUserId: CANONICAL_IDS.STAFF_USER_ID,
        countedAt: NOW,
      });

      const { counts, records, discrepancies, outbox } =
        await readCountDocuments(app);
      expect(result.lines).toHaveLength(1);
      expect(result.lines[0]).toMatchObject({
        inboundLineId: CANONICAL_IDS.LINE_1_ID,
        receivingRecordId: records[0]?.id,
        sku: 'SKU-SHIRT-800',
        productName: 'Áo thun Cotton ORCA Basic',
        declaredQty: 800,
        receivedQty: 800,
        varianceQty: 0,
        discrepancyStatus: 'NONE',
      });

      expect(counts).toHaveLength(1);
      expect(counts[0]).toMatchObject({
        receiptId: CANONICAL_IDS.RECEIPT_ID,
        inboundLineId: CANONICAL_IDS.LINE_1_ID,
        declaredQtySnapshot: 800,
        receivedQty: 800,
        varianceQty: 0,
        operationKey: SUBMIT_OPERATION_KEY,
        payloadHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        countedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
        countedAt: NOW,
        receiptVersion: 1,
        receivingRound: 1,
      });

      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        receiptId: CANONICAL_IDS.RECEIPT_ID,
        countId: counts[0]?.id,
        inboundLineId: CANONICAL_IDS.LINE_1_ID,
        lotCode: 'LOT-SHIRT-202611',
        receivedQty: 800,
        acceptedQty: 800,
        quarantinedQty: 0,
        rejectedQty: 0,
        qcState: 'APPROVED',
        receivedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
        receivedAt: NOW,
        operationKey: SUBMIT_OPERATION_KEY,
        evidenceKey: CANONICAL_IDS.VIDEO_EVIDENCE_ID,
      });
      expect(records[0]?.lotId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );

      expect(discrepancies).toHaveLength(0);
      expect(outbox).toHaveLength(0);
      const receipt = await findReceipt(app);
      expect(receipt).toMatchObject({
        status: 'COUNTED',
        version: 2,
        updatedAt: NOW,
        completedAt: null,
      });

      const inboundLine = await app.persistence
        .collection(COLLECTIONS.INBOUND_LINES)
        .findById(CANONICAL_IDS.LINE_1_ID);
      expect(inboundLine?.declaredQty).toBe(800);
    });
  });

  describe('DISCREPANCY outcome', () => {
    it('keeps intact shortage units accepted and queues exactly one seller notification', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);
      const note = 'Thiếu 50 áo so với khai báo';

      const result = await controller.submitCount(
        actor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        makeSubmitInput({
          outcome: 'DISCREPANCY',
          discrepancyNote: note,
          lines: [
            {
              inboundLineId: CANONICAL_IDS.LINE_1_ID,
              actualReceivedQty: 750,
            },
          ],
        }),
      );

      expect(result).toMatchObject({
        receiptVersion: 2,
        outcome: 'DISCREPANCY',
        receiptStatus: 'AWAITING_SELLER_CONFIRMATION',
        sellerNotified: true,
      });
      expect(result.lines[0]).toMatchObject({
        declaredQty: 800,
        receivedQty: 750,
        varianceQty: -50,
        discrepancyStatus: 'AWAITING_SELLER_CONFIRMATION',
      });

      const { counts, records, discrepancies, outbox } =
        await readCountDocuments(app);
      expect(counts).toHaveLength(1);
      expect(counts[0]).toMatchObject({
        declaredQtySnapshot: 800,
        receivedQty: 750,
        varianceQty: -50,
      });

      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        qcState: 'APPROVED',
        receivedQty: 750,
        acceptedQty: 750,
        quarantinedQty: 0,
        rejectedQty: 0,
      });

      expect(discrepancies).toHaveLength(1);
      expect(discrepancies[0]).toMatchObject({
        receiptId: CANONICAL_IDS.RECEIPT_ID,
        inboundLineId: CANONICAL_IDS.LINE_1_ID,
        receivingRecordId: records[0]?.id,
        discrepancyType: 'SHORTAGE',
        declaredQty: 800,
        actualReceivedQty: 750,
        qty: 50,
        reason: note,
        status: 'AWAITING_SELLER_CONFIRMATION',
        videoEvidenceId: CANONICAL_IDS.VIDEO_EVIDENCE_ID,
        reportedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
        sellerNotifiedAt: NOW,
        sellerAcknowledgedAt: null,
        operationKey: `${SUBMIT_OPERATION_KEY}:seller-notified:${CANONICAL_IDS.LINE_1_ID}`,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      });

      expect(outbox).toHaveLength(1);
      expect(outbox[0]).toMatchObject({
        tenantId: CANONICAL_IDS.TENANT_ID,
        warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
        eventType: 'inbound.discrepancy.seller_notified',
        aggregateId: discrepancies[0]?.id,
        operationKey: `${SUBMIT_OPERATION_KEY}:seller-notified:${CANONICAL_IDS.LINE_1_ID}`,
        createdAt: NOW,
        publishedAt: null,
      });
      const payloadJson = outbox[0]?.payloadJson ?? '';
      expect(payloadJson).toContain('"declaredQty":800');
      expect(payloadJson).toContain('"actualReceivedQty":750');
      expect(payloadJson).toContain('-50');
      const payload: unknown = JSON.parse(payloadJson);
      expect(payload).toMatchObject({
        eventType: 'inbound.discrepancy.seller_notified',
        asnId: CANONICAL_IDS.ASN_ID,
        asnCode: 'ASN-2026-0800',
        receiptId: CANONICAL_IDS.RECEIPT_ID,
        discrepancyId: discrepancies[0]?.id,
        inboundLineId: CANONICAL_IDS.LINE_1_ID,
        sku: 'SKU-SHIRT-800',
        declaredQty: 800,
        actualReceivedQty: 750,
        qty: 50,
        varianceQty: -50,
        reason: note,
        sellerName: 'Shop Thời Trang Local Brand',
        occurredAt: NOW,
      });

      const receipt = await findReceipt(app);
      expect(receipt).toMatchObject({
        status: 'AWAITING_SELLER_CONFIRMATION',
        version: 2,
        completedAt: null,
      });

      const inboundLine = await app.persistence
        .collection(COLLECTIONS.INBOUND_LINES)
        .findById(CANONICAL_IDS.LINE_1_ID);
      expect(inboundLine?.declaredQty).toBe(800);
    });

    it('classifies an actual quantity above the declared quantity as OVERAGE', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      const result = await controller.submitCount(
        actor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        makeSubmitInput({
          outcome: 'DISCREPANCY',
          discrepancyNote: 'Thừa 20 áo so với khai báo',
          lines: [
            {
              inboundLineId: CANONICAL_IDS.LINE_1_ID,
              actualReceivedQty: 820,
            },
          ],
        }),
      );

      expect(result.lines[0]).toMatchObject({
        receivedQty: 820,
        varianceQty: 20,
        discrepancyStatus: 'AWAITING_SELLER_CONFIRMATION',
      });
      const { discrepancies } = await readCountDocuments(app);
      expect(discrepancies[0]).toMatchObject({
        discrepancyType: 'OVERAGE',
        declaredQty: 800,
        actualReceivedQty: 820,
        qty: 20,
      });
    });

    it('creates a discrepancy only for the variance line in a multi-line ASN', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app, { multiLine: true });

      const result = await controller.submitCount(
        actor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        makeSubmitInput({
          outcome: 'DISCREPANCY',
          discrepancyNote: 'Thiếu 50 áo hoodie',
          lines: [
            {
              inboundLineId: CANONICAL_IDS.LINE_2_ID,
              actualReceivedQty: 150,
            },
            {
              inboundLineId: CANONICAL_IDS.LINE_1_ID,
              actualReceivedQty: 800,
            },
          ],
        }),
      );

      expect(result.lines).toHaveLength(2);
      expect(result.lines[0]).toMatchObject({
        inboundLineId: CANONICAL_IDS.LINE_1_ID,
        declaredQty: 800,
        receivedQty: 800,
        varianceQty: 0,
        discrepancyStatus: 'NONE',
      });
      expect(result.lines[1]).toMatchObject({
        inboundLineId: CANONICAL_IDS.LINE_2_ID,
        declaredQty: 200,
        receivedQty: 150,
        varianceQty: -50,
        discrepancyStatus: 'AWAITING_SELLER_CONFIRMATION',
      });

      const { counts, records, discrepancies, outbox } =
        await readCountDocuments(app);
      expect(counts).toHaveLength(2);
      expect(records).toHaveLength(2);
      const line1Record = records.find(
        (record) => record.inboundLineId === CANONICAL_IDS.LINE_1_ID,
      );
      const line2Record = records.find(
        (record) => record.inboundLineId === CANONICAL_IDS.LINE_2_ID,
      );
      expect(line1Record).toMatchObject({
        qcState: 'APPROVED',
        acceptedQty: 800,
        quarantinedQty: 0,
      });
      expect(line2Record).toMatchObject({
        qcState: 'APPROVED',
        acceptedQty: 150,
        quarantinedQty: 0,
      });

      expect(discrepancies).toHaveLength(1);
      expect(discrepancies[0]).toMatchObject({
        inboundLineId: CANONICAL_IDS.LINE_2_ID,
        receivingRecordId: line2Record?.id,
        declaredQty: 200,
        actualReceivedQty: 150,
        qty: 50,
      });
      expect(outbox).toHaveLength(1);
      expect(outbox[0]?.operationKey).toBe(
        `${SUBMIT_OPERATION_KEY}:seller-notified:${CANONICAL_IDS.LINE_2_ID}`,
      );
    });
  });

  describe('outcome validation', () => {
    it('rejects MATCHED when a line quantity differs from the declared quantity', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({
            lines: [
              {
                inboundLineId: CANONICAL_IDS.LINE_1_ID,
                actualReceivedQty: 799,
              },
            ],
          }),
        ),
      ).rejects.toMatchObject({
        statusCode: 422,
        code: 'INBOUND.MATCHED_QTY_MISMATCH',
      });

      await expectNoCountDocuments(app);
      expect(await findReceipt(app)).toMatchObject({
        status: 'RECEIVING',
        version: 1,
      });
    });

    it('rejects DISCREPANCY without a discrepancy note', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({
            outcome: 'DISCREPANCY',
            lines: [
              {
                inboundLineId: CANONICAL_IDS.LINE_1_ID,
                actualReceivedQty: 750,
              },
            ],
          }),
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INBOUND.MOBILE_INVALID_INPUT',
      });

      await expectNoCountDocuments(app);
    });

    it('rejects a discrepancy note shorter than three characters', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({
            outcome: 'DISCREPANCY',
            discrepancyNote: 'ab',
            lines: [
              {
                inboundLineId: CANONICAL_IDS.LINE_1_ID,
                actualReceivedQty: 750,
              },
            ],
          }),
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INBOUND.MOBILE_INVALID_INPUT',
        details: { field: 'discrepancyNote' },
      });

      await expectNoCountDocuments(app);
    });

    it('rejects DISCREPANCY when every line matches the declared quantity', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({
            outcome: 'DISCREPANCY',
            discrepancyNote: 'Không có sai lệch nhưng chọn sai kết quả',
          }),
        ),
      ).rejects.toMatchObject({
        statusCode: 422,
        code: 'INBOUND.DISCREPANCY_WITHOUT_VARIANCE',
      });

      await expectNoCountDocuments(app);
    });
  });

  describe('video evidence invariant', () => {
    it('rejects an unverified video evidence', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);
      await app.persistence
        .collection(COLLECTIONS.RECEIPT_EVIDENCE)
        .update(CANONICAL_IDS.VIDEO_EVIDENCE_ID, (evidence) => ({
          ...evidence,
          verifiedAt: null,
        }));

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'INBOUND.VIDEO_EVIDENCE_NOT_VERIFIED',
      });

      await expectNoCountDocuments(app);
      expect(await findReceipt(app)).toMatchObject({
        status: 'RECEIVING',
        version: 1,
      });
    });

    it('rejects a verified video evidence that belongs to another receipt', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);
      await app.persistence.collection(COLLECTIONS.RECEIPT_EVIDENCE).insert(
        makeCanonicalVideoEvidence({
          id: OTHER_EVIDENCE_ID,
          receiptId: OTHER_RECEIPT_ID,
          operationKey: '66666666-6666-4666-8666-666666666666',
        }),
      );

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({ videoEvidenceId: OTHER_EVIDENCE_ID }),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'INBOUND.VIDEO_EVIDENCE_NOT_FOUND',
      });

      await expectNoCountDocuments(app);
    });
  });

  describe('optimistic concurrency', () => {
    it('rejects a stale expectedReceiptVersion without writing', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({ expectedReceiptVersion: 7 }),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'INBOUND.VERSION_CONFLICT',
      });

      await expectNoCountDocuments(app);
      expect(await findReceipt(app)).toMatchObject({
        status: 'RECEIVING',
        version: 1,
      });
    });
  });

  describe('line coverage validation', () => {
    it('rejects missing or duplicate lines with structured details', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({ lines: [] }),
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INBOUND.MOBILE_INVALID_INPUT',
        details: { missingLineIds: [CANONICAL_IDS.LINE_1_ID] },
      });

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({
            lines: [
              {
                inboundLineId: CANONICAL_IDS.LINE_1_ID,
                actualReceivedQty: 800,
              },
              {
                inboundLineId: CANONICAL_IDS.LINE_1_ID,
                actualReceivedQty: 800,
              },
            ],
          }),
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INBOUND.MOBILE_INVALID_INPUT',
        details: { duplicateLineIds: [CANONICAL_IDS.LINE_1_ID] },
      });

      await expectNoCountDocuments(app);
    });

    it('rejects an unknown inbound line id', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({
            lines: [
              {
                inboundLineId: UNKNOWN_LINE_ID,
                actualReceivedQty: 10,
              },
            ],
          }),
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INBOUND.MOBILE_INVALID_INPUT',
        details: { unknownLineIds: [UNKNOWN_LINE_ID] },
      });

      await expectNoCountDocuments(app);
    });

    it('rejects a non-integer or negative actualReceivedQty', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({
            lines: [
              {
                inboundLineId: CANONICAL_IDS.LINE_1_ID,
                actualReceivedQty: -1,
              },
            ],
          }),
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INBOUND.MOBILE_INVALID_INPUT',
        details: { invalidQtyLineIds: [CANONICAL_IDS.LINE_1_ID] },
      });

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({
            lines: [
              {
                inboundLineId: CANONICAL_IDS.LINE_1_ID,
                actualReceivedQty: 1.5,
              },
            ],
          }),
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INBOUND.MOBILE_INVALID_INPUT',
      });

      await expectNoCountDocuments(app);
    });
  });

  describe('idempotency', () => {
    it('replays the same operationKey without duplicating counts, records or outbox events', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);
      const input = makeSubmitInput({
        outcome: 'DISCREPANCY',
        discrepancyNote: 'Thiếu 50 áo so với khai báo',
        lines: [
          {
            inboundLineId: CANONICAL_IDS.LINE_1_ID,
            actualReceivedQty: 750,
          },
        ],
      });

      const first = await controller.submitCount(
        actor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        input,
      );
      const second = await controller.submitCount(
        actor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        input,
      );

      expect(second).toEqual(first);

      const { counts, records, discrepancies, outbox } =
        await readCountDocuments(app);
      expect(counts).toHaveLength(1);
      expect(records).toHaveLength(1);
      expect(discrepancies).toHaveLength(1);
      expect(outbox).toHaveLength(1);
      expect(await findReceipt(app)).toMatchObject({
        status: 'AWAITING_SELLER_CONFIRMATION',
        version: 2,
      });
    });

    it('rejects an operationKey already used by another ASN receipt', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);
      await app.persistence.collection(COLLECTIONS.INBOUND_RECEIPTS).insert(
        makeCanonicalReceipt({
          id: OTHER_RECEIPT_ID,
          inboundShipmentId: OTHER_ASN_ID,
          operationKey: '77777777-7777-4777-8777-777777777777',
          status: 'COUNTED',
        }),
      );
      await app.persistence.collection(COLLECTIONS.RECEIPT_COUNTS).insert({
        id: '00000540-0000-4000-8000-000000000001',
        tenantId: CANONICAL_IDS.TENANT_ID,
        warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
        receiptId: OTHER_RECEIPT_ID,
        inboundLineId: CANONICAL_IDS.LINE_1_ID,
        declaredQtySnapshot: 800,
        receivedQty: 800,
        varianceQty: 0,
        operationKey: SUBMIT_OPERATION_KEY,
        payloadHash: 'a'.repeat(64),
        countedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
        countedAt: NOW,
        receiptVersion: 1,
        receivingRound: 1,
      });

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'INBOUND.IDEMPOTENCY_CONFLICT',
      });

      const { counts, records, discrepancies, outbox } =
        await readCountDocuments(app);
      expect(counts).toHaveLength(1);
      expect(records).toHaveLength(0);
      expect(discrepancies).toHaveLength(0);
      expect(outbox).toHaveLength(0);
      expect(await findReceipt(app)).toMatchObject({
        status: 'RECEIVING',
        version: 1,
      });
    });
  });

  describe('preconditions', () => {
    it('rejects with INBOUND.ASN_NOT_FOUND when the ASN does not exist', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          OTHER_ASN_ID,
          makeSubmitInput(),
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'INBOUND.ASN_NOT_FOUND',
        message: 'Không tìm thấy phiếu gửi hàng',
      });

      await expectNoCountDocuments(app);
    });

    it('rejects with INBOUND.RECEIPT_STATE_INVALID when no receipt is receiving', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);
      await app.persistence
        .collection(COLLECTIONS.INBOUND_RECEIPTS)
        .update(CANONICAL_IDS.RECEIPT_ID, (receipt) => ({
          ...receipt,
          status: 'COUNTED',
        }));

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'INBOUND.RECEIPT_STATE_INVALID',
        message: 'Phiên nhận hàng không ở trạng thái kiểm đếm.',
      });

      await expectNoCountDocuments(app);
    });

    it('rejects an operationKey that is not a UUIDv4', async () => {
      const { app, controller, actor, warehouseId } = createSubject();
      await seedReadyToCount(app);

      await expect(
        controller.submitCount(
          actor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput({ operationKey: 'not-a-uuid' }),
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INBOUND.MOBILE_INVALID_INPUT',
      });

      await expectNoCountDocuments(app);
    });

    it('rejects with INBOUND.FORBIDDEN_WAREHOUSE_SCOPE for an unassigned warehouse', async () => {
      const { app, controller, warehouseId } = createSubject();
      await seedReadyToCount(app);
      const otherWarehouseActor = makeCanonicalActor({
        assignedWarehouseIds: [CANONICAL_IDS.OTHER_WAREHOUSE_ID],
      });

      await expect(
        controller.submitCount(
          otherWarehouseActor,
          warehouseId,
          CANONICAL_IDS.ASN_ID,
          makeSubmitInput(),
        ),
      ).rejects.toMatchObject({
        statusCode: 403,
        code: 'INBOUND.FORBIDDEN_WAREHOUSE_SCOPE',
      });

      await expectNoCountDocuments(app);
    });
  });
});

describe('C05 route metadata', () => {
  it('declares the submit-count POST route as dynamic and exports the package wiring', () => {
    expect(C05_ROUTES).toEqual([
      {
        method: 'POST',
        path: '/asns/:asnId/submit-count',
        handler: 'submitCount',
        routeKind: 'DYNAMIC',
      },
    ]);
    expect(C05_CONTROLLERS).toEqual([CountDiscrepancyController]);
    expect(C05_PROVIDERS).toHaveLength(1);
  });
});
