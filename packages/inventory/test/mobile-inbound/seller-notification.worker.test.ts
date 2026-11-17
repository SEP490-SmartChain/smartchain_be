import {
  COLLECTIONS,
  InMemoryContentPersistence,
  MobileInboundDomainError,
  type MobileClockPort,
  type NotificationOutboxDoc,
} from '../../src/lib/mobile-inbound/shared';
import {
  SellerNotificationWorker,
  type SellerDiscrepancyNotification,
  type SellerNotificationTransport,
} from '../../src/lib/mobile-inbound/runtime/seller-notification.worker';

const NOW = '2026-11-15T10:30:00.000Z';
const OUTBOX_ID = '00000550-0000-4000-8000-000000000001';
const DISCREPANCY_ID = '00000540-0000-4000-8000-000000000001';
const LINE_ID = '00000510-0000-4000-8000-000000000001';
const RECEIPT_ID = '00000520-0000-4000-8000-000000000001';
const ASN_ID = '00000500-0000-4000-8000-000000000001';
const TENANT_ID = '00000100-0000-4000-8000-000000000001';
const WAREHOUSE_ID = '00000400-0000-4000-8000-000000000001';

function makeOutbox(
  overrides?: Partial<NotificationOutboxDoc>,
): NotificationOutboxDoc {
  return {
    id: OUTBOX_ID,
    tenantId: TENANT_ID,
    warehouseId: WAREHOUSE_ID,
    eventType: 'inbound.discrepancy.seller_notified',
    aggregateId: DISCREPANCY_ID,
    payloadJson: JSON.stringify({
      eventType: 'inbound.discrepancy.seller_notified',
      asnId: ASN_ID,
      asnCode: 'ASN-2026-0800',
      receiptId: RECEIPT_ID,
      discrepancyId: DISCREPANCY_ID,
      inboundLineId: LINE_ID,
      sku: 'SKU-SHIRT-800',
      declaredQty: 800,
      actualReceivedQty: 750,
      qty: 50,
      reason: 'Thiếu 50 áo khi mở kiện',
      sellerName: 'Shop Thời Trang Local Brand',
      occurredAt: NOW,
    }),
    operationKey: '22222222-2222-4222-8222-222222222222:seller-notified',
    createdAt: NOW,
    publishedAt: null,
    ...overrides,
  };
}

class RecordingTransport implements SellerNotificationTransport {
  readonly sent: SellerDiscrepancyNotification[] = [];

  async send(notification: SellerDiscrepancyNotification): Promise<void> {
    this.sent.push(notification);
  }
}

class FailingTransport implements SellerNotificationTransport {
  async send(): Promise<void> {
    throw new Error('SMTP unavailable');
  }
}

function createWorker(
  persistence: InMemoryContentPersistence,
  transport: SellerNotificationTransport,
): SellerNotificationWorker {
  const clock: MobileClockPort = { nowIso: () => NOW };
  return new SellerNotificationWorker(persistence, clock, transport);
}

describe('SellerNotificationWorker', () => {
  it('publishes a queued seller discrepancy notification and marks it published', async () => {
    const persistence = new InMemoryContentPersistence();
    await persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .insert(makeOutbox());
    const transport = new RecordingTransport();

    const result = await createWorker(persistence, transport).runOnce();

    expect(result).toEqual({ processed: 1, published: 1, failed: 0 });
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]).toMatchObject({
      discrepancyId: DISCREPANCY_ID,
      declaredQty: 800,
      actualReceivedQty: 750,
      qty: 50,
      sku: 'SKU-SHIRT-800',
    });
    const stored = await persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .findById(OUTBOX_ID);
    expect(stored?.publishedAt).toBe(NOW);
  });

  it('does not publish the same outbox row twice', async () => {
    const persistence = new InMemoryContentPersistence();
    await persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .insert(makeOutbox());
    const transport = new RecordingTransport();
    const worker = createWorker(persistence, transport);

    await worker.runOnce();
    const second = await worker.runOnce();

    expect(second).toEqual({ processed: 0, published: 0, failed: 0 });
    expect(transport.sent).toHaveLength(1);
  });

  it('keeps a row unpublished and reports failure when the transport fails', async () => {
    const persistence = new InMemoryContentPersistence();
    await persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .insert(makeOutbox());

    const result = await createWorker(
      persistence,
      new FailingTransport(),
    ).runOnce();

    expect(result).toEqual({ processed: 1, published: 0, failed: 1 });
    const stored = await persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .findById(OUTBOX_ID);
    expect(stored?.publishedAt).toBeNull();
  });

  it('reports malformed payloads as failed without throwing', async () => {
    const persistence = new InMemoryContentPersistence();
    await persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .insert(makeOutbox({ payloadJson: '{not-json' }));
    const transport = new RecordingTransport();

    const result = await createWorker(persistence, transport).runOnce();

    expect(result).toEqual({ processed: 1, published: 0, failed: 1 });
    expect(transport.sent).toHaveLength(0);
  });

  it('ignores other outbox event types', async () => {
    const persistence = new InMemoryContentPersistence();
    await persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .insert(makeOutbox({ eventType: 'inbound.receipt.completed' }));
    const transport = new RecordingTransport();

    const result = await createWorker(persistence, transport).runOnce();

    expect(result).toEqual({ processed: 0, published: 0, failed: 0 });
  });

  it('rejects an invalid limit', async () => {
    const persistence = new InMemoryContentPersistence();
    const worker = createWorker(persistence, new RecordingTransport());

    await expect(worker.runOnce(0)).rejects.toBeInstanceOf(
      MobileInboundDomainError,
    );
  });
});
