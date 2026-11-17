import {
  CANONICAL_IDS,
  COLLECTIONS,
  createTestApp,
  makeCanonicalActor,
  seedCanonicalMobileInboundScenario,
} from '../../src/lib/mobile-inbound/shared';
import {
  AsnLookupController,
  AsnLookupService,
} from '../../src/lib/mobile-inbound/features/asn-lookup';
import {
  VideoEvidenceController,
  VideoEvidenceService,
} from '../../src/lib/mobile-inbound/features/video-evidence';
import {
  CountDiscrepancyController,
  CountDiscrepancyService,
} from '../../src/lib/mobile-inbound/features/count-discrepancy';
import {
  QrPutawayController,
  QrPutawayService,
} from '../../src/lib/mobile-inbound/features/qr-putaway';
import { ContentPersistenceMobileInboundRepository } from '../../src/lib/mobile-inbound/runtime/mobile-inbound.repository';

const CLOCK_NOW = '2026-11-15T10:00:00.000Z';
const START_KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PRESIGN_KEY = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const COUNT_KEY = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PUTAWAY_KEY = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const VIDEO_SHA = 'a'.repeat(64);
const VIDEO_BYTES = 15_728_640;

function createSubject() {
  // Exercise the C11 repository-shaped port, not the feature-local fallback.
  const app = createTestApp({
    controllers: [],
    providers: [],
    nowIso: CLOCK_NOW,
  });
  const repository = new ContentPersistenceMobileInboundRepository(
    app.persistence,
  );
  const clock = app.clock;

  return {
    app,
    repository,
    lookup: new AsnLookupController(
      new AsnLookupService(null, clock, repository),
    ),
    video: new VideoEvidenceController(
      new VideoEvidenceService(null, clock, repository),
    ),
    count: new CountDiscrepancyController(
      new CountDiscrepancyService(null, clock, repository),
    ),
    putaway: new QrPutawayController(
      new QrPutawayService(null, clock, repository),
    ),
    actor: makeCanonicalActor(),
    warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
  };
}

async function openInspectionSession(
  subject: ReturnType<typeof createSubject>,
  operationKey = START_KEY,
) {
  const lookup = await subject.lookup.lookup(
    subject.actor,
    subject.warehouseId,
    'ASN-2026-0800',
  );
  const session = await subject.lookup.startInspection(
    subject.actor,
    subject.warehouseId,
    lookup.asnId,
    {
      operationKey,
      expectedAsnVersion: lookup.asnVersion,
    },
  );
  const presign = await subject.video.presign(
    subject.actor,
    subject.warehouseId,
    session.asnId,
    {
      operationKey: PRESIGN_KEY,
      contentType: 'video/mp4',
      fileSizeBytes: VIDEO_BYTES,
      sha256: VIDEO_SHA,
      note: 'Video mở kiện và kiểm đếm',
      expectedRound: session.receivingRound,
    },
  );
  const evidence = await subject.video.confirm(
    subject.actor,
    subject.warehouseId,
    session.asnId,
    presign.evidenceId,
  );
  return { lookup, session, presign, evidence };
}

describe('Mobile inbound E2E — matched flow', () => {
  it('receives 800/800, puts away to the scanned bin and makes stock SELLABLE', async () => {
    const subject = createSubject();
    await seedCanonicalMobileInboundScenario(subject.app.persistence);
    const { session, evidence } = await openInspectionSession(subject);

    const count = await subject.count.submitCount(
      subject.actor,
      subject.warehouseId,
      session.asnId,
      {
        operationKey: COUNT_KEY,
        expectedReceiptVersion: session.receiptVersion,
        videoEvidenceId: evidence.evidenceId,
        outcome: 'MATCHED',
        lines: [
          {
            inboundLineId: CANONICAL_IDS.LINE_1_ID,
            actualReceivedQty: 800,
          },
        ],
      },
    );

    expect(count).toMatchObject({
      asnId: CANONICAL_IDS.ASN_ID,
      receiptId: session.receiptId,
      receiptVersion: 2,
      outcome: 'MATCHED',
      receiptStatus: 'COUNTED',
      videoEvidenceId: evidence.evidenceId,
      sellerNotified: false,
    });
    expect(count.lines[0]).toMatchObject({
      declaredQty: 800,
      receivedQty: 800,
      varianceQty: 0,
      discrepancyStatus: 'NONE',
    });

    const bin = await subject.putaway.lookupBin(
      subject.actor,
      subject.warehouseId,
      'QR-BIN-A01-R02-S01',
    );
    const completion = await subject.putaway.confirmPutaway(
      subject.actor,
      subject.warehouseId,
      session.asnId,
      {
        operationKey: PUTAWAY_KEY,
        expectedReceiptVersion: count.receiptVersion,
        scannedBinCode: bin.barcode,
      },
    );

    expect(completion).toMatchObject({
      asnId: CANONICAL_IDS.ASN_ID,
      receiptId: session.receiptId,
      receiptStatus: 'COMPLETED',
      asnStatus: 'COMPLETED',
      binId: CANONICAL_IDS.BIN_STORAGE_ID,
      putawayByUserId: CANONICAL_IDS.STAFF_USER_ID,
      putawayAt: CLOCK_NOW,
      sellerNotificationQueued: false,
    });
    expect(completion.effects).toHaveLength(1);
    expect(completion.effects[0]).toMatchObject({
      putawayQty: 800,
      stockState: 'SELLABLE',
      toBinId: CANONICAL_IDS.BIN_STORAGE_ID,
    });

    const stock = await subject.app.persistence
      .collection(COLLECTIONS.INVENTORY_STOCKS)
      .findById(completion.effects[0]?.stockId ?? '');
    expect(stock).toMatchObject({
      binId: CANONICAL_IDS.BIN_STORAGE_ID,
      stockState: 'SELLABLE',
      onHandQty: 800,
      reservedQty: 0,
    });

    const task = await subject.app.persistence
      .collection(COLLECTIONS.PUTAWAY_TASKS)
      .findById(completion.effects[0]?.putawayTaskId ?? '');
    expect(task).toMatchObject({
      status: 'COMPLETED',
      confirmedQty: 800,
      putawayByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
      putawayAt: CLOCK_NOW,
      resultingStockState: 'SELLABLE',
    });

    const transactions = await subject.app.persistence
      .collection(COLLECTIONS.INVENTORY_TRANSACTIONS)
      .findMany(() => true);
    expect(transactions).toHaveLength(1);
    expect(transactions[0]).toMatchObject({
      type: 'PUTAWAY',
      onHandDelta: 800,
      actorPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
    });

    const binAfter = await subject.app.persistence
      .collection(COLLECTIONS.BIN_LOCATIONS)
      .findById(CANONICAL_IDS.BIN_STORAGE_ID);
    expect(binAfter).toMatchObject({
      availableWeightG: 450_000 - 800 * 200,
      availableVolumeM3: '4.100000',
    });

    const line = await subject.app.persistence
      .collection(COLLECTIONS.INBOUND_LINES)
      .findById(CANONICAL_IDS.LINE_1_ID);
    expect(line?.declaredQty).toBe(800);

    const receipt = await subject.app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findById(session.receiptId);
    expect(receipt).toMatchObject({
      status: 'COMPLETED',
      version: 3,
      completedAt: CLOCK_NOW,
    });

    const discrepancies = await subject.app.persistence
      .collection(COLLECTIONS.INBOUND_DISCREPANCIES)
      .findMany(() => true);
    expect(discrepancies).toHaveLength(0);
    const outbox = await subject.app.persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .findMany(() => true);
    expect(outbox).toHaveLength(0);
  });
});

describe('Mobile inbound E2E — discrepancy flow', () => {
  it('keeps declaredQty=800, accepts 750 and notifies the seller while the 50-unit variance stays open', async () => {
    const subject = createSubject();
    await seedCanonicalMobileInboundScenario(subject.app.persistence);
    const { session, evidence } = await openInspectionSession(subject);

    const count = await subject.count.submitCount(
      subject.actor,
      subject.warehouseId,
      session.asnId,
      {
        operationKey: COUNT_KEY,
        expectedReceiptVersion: session.receiptVersion,
        videoEvidenceId: evidence.evidenceId,
        outcome: 'DISCREPANCY',
        discrepancyNote: 'Thiếu 50 áo thun khi mở kiện kiểm đếm.',
        lines: [
          {
            inboundLineId: CANONICAL_IDS.LINE_1_ID,
            actualReceivedQty: 750,
          },
        ],
      },
    );

    expect(count).toMatchObject({
      receiptId: session.receiptId,
      receiptVersion: 2,
      outcome: 'DISCREPANCY',
      receiptStatus: 'AWAITING_SELLER_CONFIRMATION',
      sellerNotified: true,
    });
    expect(count.lines[0]).toMatchObject({
      declaredQty: 800,
      receivedQty: 750,
      varianceQty: -50,
      discrepancyStatus: 'AWAITING_SELLER_CONFIRMATION',
    });

    const line = await subject.app.persistence
      .collection(COLLECTIONS.INBOUND_LINES)
      .findById(CANONICAL_IDS.LINE_1_ID);
    expect(line?.declaredQty).toBe(800);

    const discrepancies = await subject.app.persistence
      .collection(COLLECTIONS.INBOUND_DISCREPANCIES)
      .findMany((row) => row.receiptId === session.receiptId);
    expect(discrepancies).toHaveLength(1);
    expect(discrepancies[0]).toMatchObject({
      declaredQty: 800,
      actualReceivedQty: 750,
      qty: 50,
      discrepancyType: 'SHORTAGE',
      status: 'AWAITING_SELLER_CONFIRMATION',
      videoEvidenceId: evidence.evidenceId,
      reportedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
    });

    const outboxBefore = await subject.app.persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .findMany(
        (row) =>
          row.eventType === 'inbound.discrepancy.seller_notified' &&
          row.publishedAt === null,
      );
    expect(outboxBefore).toHaveLength(1);
    const payload: unknown = JSON.parse(outboxBefore[0]?.payloadJson ?? '{}');
    expect(payload).toMatchObject({
      declaredQty: 800,
      actualReceivedQty: 750,
      qty: 50,
    });

    const bin = await subject.putaway.lookupBin(
      subject.actor,
      subject.warehouseId,
      'BIN-A01-R02-S01',
    );
    const completion = await subject.putaway.confirmPutaway(
      subject.actor,
      subject.warehouseId,
      session.asnId,
      {
        operationKey: PUTAWAY_KEY,
        expectedReceiptVersion: count.receiptVersion,
        scannedBinCode: bin.barcode,
      },
    );

    expect(completion).toMatchObject({
      receiptStatus: 'AWAITING_SELLER_CONFIRMATION',
      asnStatus: 'DISCREPANCY_PENDING',
      binId: CANONICAL_IDS.BIN_STORAGE_ID,
      putawayByUserId: CANONICAL_IDS.STAFF_USER_ID,
      sellerNotificationQueued: true,
    });
    expect(completion.effects).toHaveLength(1);
    expect(completion.effects[0]).toMatchObject({
      putawayQty: 750,
      stockState: 'SELLABLE',
    });

    const stock = await subject.app.persistence
      .collection(COLLECTIONS.INVENTORY_STOCKS)
      .findById(completion.effects[0]?.stockId ?? '');
    expect(stock).toMatchObject({
      stockState: 'SELLABLE',
      onHandQty: 750,
      binId: CANONICAL_IDS.BIN_STORAGE_ID,
    });

    const receipt = await subject.app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findById(session.receiptId);
    expect(receipt).toMatchObject({
      status: 'AWAITING_SELLER_CONFIRMATION',
      version: 3,
      completedAt: null,
    });

    const asn = await subject.app.persistence
      .collection(COLLECTIONS.INBOUND_SHIPMENTS)
      .findById(CANONICAL_IDS.ASN_ID);
    expect(asn).toMatchObject({
      status: 'DISCREPANCY_PENDING',
      version: 3,
    });

    const outboxAfter = await subject.app.persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .findMany(() => true);
    expect(outboxAfter).toHaveLength(1);

    await expect(
      subject.putaway.confirmPutaway(
        subject.actor,
        subject.warehouseId,
        session.asnId,
        {
          operationKey: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          expectedReceiptVersion: completion.receiptVersion,
          scannedBinCode: bin.barcode,
        },
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INBOUND.PUTAWAY_ALREADY_COMPLETED',
    });
  });

  it('keeps intact units sellable while a multi-SKU receipt is short on one line', async () => {
    const subject = createSubject();
    await seedCanonicalMobileInboundScenario(subject.app.persistence, {
      multiLine: true,
    });
    const { session, evidence } = await openInspectionSession(subject);

    const count = await subject.count.submitCount(
      subject.actor,
      subject.warehouseId,
      session.asnId,
      {
        operationKey: COUNT_KEY,
        expectedReceiptVersion: session.receiptVersion,
        videoEvidenceId: evidence.evidenceId,
        outcome: 'DISCREPANCY',
        discrepancyNote: 'Thiếu 50 áo khoác Hoodie so với khai báo.',
        lines: [
          {
            inboundLineId: CANONICAL_IDS.LINE_1_ID,
            actualReceivedQty: 800,
          },
          {
            inboundLineId: CANONICAL_IDS.LINE_2_ID,
            actualReceivedQty: 150,
          },
        ],
      },
    );

    expect(count.lines).toHaveLength(2);
    expect(count.lines[0]?.discrepancyStatus).toBe('NONE');
    expect(count.lines[1]).toMatchObject({
      declaredQty: 200,
      receivedQty: 150,
      varianceQty: -50,
      discrepancyStatus: 'AWAITING_SELLER_CONFIRMATION',
    });

    const bin = await subject.putaway.lookupBin(
      subject.actor,
      subject.warehouseId,
      'QR-BIN-A01-R02-S01',
    );
    const completion = await subject.putaway.confirmPutaway(
      subject.actor,
      subject.warehouseId,
      session.asnId,
      {
        operationKey: PUTAWAY_KEY,
        expectedReceiptVersion: count.receiptVersion,
        scannedBinCode: bin.barcode,
      },
    );

    expect(completion.effects).toHaveLength(2);
    expect(
      completion.effects.every((effect) => effect.stockState === 'SELLABLE'),
    ).toBe(true);
    expect(completion.receiptStatus).toBe('AWAITING_SELLER_CONFIRMATION');
    expect(completion.asnStatus).toBe('DISCREPANCY_PENDING');
  });
});
