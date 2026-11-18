import {
  COLLECTIONS,
  type BinLocationDoc,
  type ContentPersistence,
  type InboundDiscrepancyDoc,
  type InboundLineDoc,
  type InboundReceiptDoc,
  type InboundShipmentDoc,
  type InventoryStockDoc,
  type InventoryTransactionDoc,
  type NotificationOutboxDoc,
  type PutawayTaskDoc,
  type ReceiptCountDoc,
  type ReceiptEvidenceDoc,
  type ReceivingRecordDoc,
} from '../shared';

export const MOBILE_INBOUND_REPOSITORY = Symbol('MOBILE_INBOUND_REPOSITORY');

/**
 * C11 repository-shaped persistence port.
 *
 * Replacing the frozen `ContentPersistence.findMany(predicate)` surface with
 * named queries keeps Prisma predicates out of the domain and lets the runtime
 * adapter scope every read to the current warehouse/RLS context.
 */
export interface MobileInboundRepository {
  runInTransaction<T>(
    fn: (repository: MobileInboundRepository) => Promise<T>,
  ): Promise<T>;

  findShipmentByCode(
    warehouseId: string,
    code: string,
  ): Promise<InboundShipmentDoc | null>;
  findShipmentById(
    warehouseId: string,
    asnId: string,
  ): Promise<InboundShipmentDoc | null>;
  updateShipment(
    id: string,
    updater: (current: InboundShipmentDoc) => InboundShipmentDoc,
  ): Promise<InboundShipmentDoc>;

  findLinesByShipment(asnId: string): Promise<readonly InboundLineDoc[]>;
  findLineById(lineId: string): Promise<InboundLineDoc | null>;

  findLatestReceipt(asnId: string): Promise<InboundReceiptDoc | null>;
  findReceivingReceipt(asnId: string): Promise<InboundReceiptDoc | null>;
  findReceiptById(receiptId: string): Promise<InboundReceiptDoc | null>;
  findReceiptByOperationKey(
    operationKey: string,
  ): Promise<InboundReceiptDoc | null>;
  findReceiptsByShipment(asnId: string): Promise<readonly InboundReceiptDoc[]>;
  insertReceipt(receipt: InboundReceiptDoc): Promise<InboundReceiptDoc>;
  updateReceipt(
    id: string,
    updater: (current: InboundReceiptDoc) => InboundReceiptDoc,
  ): Promise<InboundReceiptDoc>;

  findEvidenceByOperationKey(
    operationKey: string,
  ): Promise<ReceiptEvidenceDoc | null>;
  findEvidenceForReceipt(
    receiptId: string,
    evidenceId: string,
  ): Promise<ReceiptEvidenceDoc | null>;
  listEvidenceForReceipt(
    receiptId: string,
  ): Promise<readonly ReceiptEvidenceDoc[]>;
  insertEvidence(evidence: ReceiptEvidenceDoc): Promise<ReceiptEvidenceDoc>;
  updateEvidence(
    id: string,
    updater: (current: ReceiptEvidenceDoc) => ReceiptEvidenceDoc,
  ): Promise<ReceiptEvidenceDoc>;

  findReceiptCountsByRequestKey(
    requestKey: string,
  ): Promise<readonly ReceiptCountDoc[]>;
  findReceiptCountsForRequest(
    receiptId: string,
    requestKey: string,
  ): Promise<readonly ReceiptCountDoc[]>;
  insertReceiptCount(count: ReceiptCountDoc): Promise<ReceiptCountDoc>;

  findReceivingRecordsByReceipt(
    receiptId: string,
  ): Promise<readonly ReceivingRecordDoc[]>;
  findReceivingRecordsForRequest(
    receiptId: string,
    requestKey: string,
  ): Promise<readonly ReceivingRecordDoc[]>;
  insertReceivingRecord(
    record: ReceivingRecordDoc,
  ): Promise<ReceivingRecordDoc>;

  findDiscrepanciesByReceipt(
    receiptId: string,
  ): Promise<readonly InboundDiscrepancyDoc[]>;
  findDiscrepanciesForRequest(
    receiptId: string,
    requestKey: string,
  ): Promise<readonly InboundDiscrepancyDoc[]>;
  insertDiscrepancy(
    discrepancy: InboundDiscrepancyDoc,
  ): Promise<InboundDiscrepancyDoc>;

  findPutawayTasksByOperationKey(
    operationKey: string,
  ): Promise<readonly PutawayTaskDoc[]>;
  findPutawayTasksByReceipt(
    receiptId: string,
  ): Promise<readonly PutawayTaskDoc[]>;
  insertPutawayTask(task: PutawayTaskDoc): Promise<PutawayTaskDoc>;

  findBinByCode(
    warehouseId: string,
    scannedCode: string,
  ): Promise<BinLocationDoc | null>;
  updateBin(
    id: string,
    updater: (current: BinLocationDoc) => BinLocationDoc,
  ): Promise<BinLocationDoc>;

  findStocksByBinAndLots(
    warehouseId: string,
    binId: string,
    lotIds: readonly string[],
  ): Promise<readonly InventoryStockDoc[]>;
  insertStock(stock: InventoryStockDoc): Promise<InventoryStockDoc>;
  insertInventoryTransaction(
    transaction: InventoryTransactionDoc,
  ): Promise<InventoryTransactionDoc>;

  insertNotificationOutbox(
    row: NotificationOutboxDoc,
  ): Promise<NotificationOutboxDoc>;
  findPendingSellerNotifications(
    limit: number,
  ): Promise<readonly NotificationOutboxDoc[]>;
  markOutboxPublished(
    id: string,
    publishedAt: string,
  ): Promise<NotificationOutboxDoc>;
}

function byLineNo(left: InboundLineDoc, right: InboundLineDoc): number {
  return left.lineNo - right.lineNo;
}

function byRoundDesc(
  left: InboundReceiptDoc,
  right: InboundReceiptDoc,
): number {
  return right.receivingRound - left.receivingRound;
}

function byCreatedAtDesc(
  left: { readonly createdAt: string; readonly id: string },
  right: { readonly createdAt: string; readonly id: string },
): number {
  return (
    right.createdAt.localeCompare(left.createdAt) ||
    right.id.localeCompare(left.id)
  );
}

/**
 * Adapter for the Wave 1 in-memory persistence and for the isolated test
 * harness. Production receives `PrismaMobileInboundRepository` instead.
 */
export class ContentPersistenceMobileInboundRepository
  implements MobileInboundRepository
{
  constructor(private readonly persistence: ContentPersistence) {}

  async runInTransaction<T>(
    fn: (repository: MobileInboundRepository) => Promise<T>,
  ): Promise<T> {
    return this.persistence.runInTransaction((tx) =>
      fn(new ContentPersistenceMobileInboundRepository(tx)),
    );
  }

  async findShipmentByCode(
    warehouseId: string,
    code: string,
  ): Promise<InboundShipmentDoc | null> {
    const shipments = await this.persistence
      .collection(COLLECTIONS.INBOUND_SHIPMENTS)
      .findMany(
        (shipment) =>
          shipment.warehouseId === warehouseId &&
          shipment.status !== 'DRAFT' &&
          shipment.status !== 'CANCELLED',
      );
    return (
      shipments.find((shipment) => shipment.asnCode === code) ??
      shipments.find((shipment) => shipment.externalReference === code) ??
      shipments.find((shipment) => shipment.cartonLabelRefs.includes(code)) ??
      null
    );
  }

  async findShipmentById(
    warehouseId: string,
    asnId: string,
  ): Promise<InboundShipmentDoc | null> {
    const shipment = await this.persistence
      .collection(COLLECTIONS.INBOUND_SHIPMENTS)
      .findById(asnId);
    return shipment?.warehouseId === warehouseId ? shipment : null;
  }

  async updateShipment(
    id: string,
    updater: (current: InboundShipmentDoc) => InboundShipmentDoc,
  ): Promise<InboundShipmentDoc> {
    return this.persistence
      .collection(COLLECTIONS.INBOUND_SHIPMENTS)
      .update(id, updater);
  }

  async findLinesByShipment(asnId: string): Promise<readonly InboundLineDoc[]> {
    const lines = await this.persistence
      .collection(COLLECTIONS.INBOUND_LINES)
      .findMany((line) => line.inboundShipmentId === asnId);
    return [...lines].sort(byLineNo);
  }

  async findLineById(lineId: string): Promise<InboundLineDoc | null> {
    return this.persistence
      .collection(COLLECTIONS.INBOUND_LINES)
      .findById(lineId);
  }

  async findLatestReceipt(asnId: string): Promise<InboundReceiptDoc | null> {
    const receipts = await this.findReceiptsByShipment(asnId);
    return receipts[0] ?? null;
  }

  async findReceivingReceipt(asnId: string): Promise<InboundReceiptDoc | null> {
    const receipts = await this.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findMany(
        (receipt) =>
          receipt.inboundShipmentId === asnId && receipt.status === 'RECEIVING',
      );
    return [...receipts].sort(byRoundDesc)[0] ?? null;
  }

  async findReceiptById(receiptId: string): Promise<InboundReceiptDoc | null> {
    return this.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findById(receiptId);
  }

  async findReceiptByOperationKey(
    operationKey: string,
  ): Promise<InboundReceiptDoc | null> {
    return this.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findOne((receipt) => receipt.operationKey === operationKey);
  }

  async findReceiptsByShipment(
    asnId: string,
  ): Promise<readonly InboundReceiptDoc[]> {
    const receipts = await this.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findMany((receipt) => receipt.inboundShipmentId === asnId);
    return [...receipts].sort(byRoundDesc);
  }

  async insertReceipt(receipt: InboundReceiptDoc): Promise<InboundReceiptDoc> {
    return this.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .insert(receipt);
  }

  async updateReceipt(
    id: string,
    updater: (current: InboundReceiptDoc) => InboundReceiptDoc,
  ): Promise<InboundReceiptDoc> {
    return this.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .update(id, updater);
  }

  async findEvidenceByOperationKey(
    operationKey: string,
  ): Promise<ReceiptEvidenceDoc | null> {
    return this.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findOne(
        (evidence) =>
          evidence.operationKey === operationKey && evidence.deletedAt === null,
      );
  }

  async findEvidenceForReceipt(
    receiptId: string,
    evidenceId: string,
  ): Promise<ReceiptEvidenceDoc | null> {
    return this.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findOne(
        (evidence) =>
          evidence.id === evidenceId &&
          evidence.receiptId === receiptId &&
          evidence.deletedAt === null,
      );
  }

  async listEvidenceForReceipt(
    receiptId: string,
  ): Promise<readonly ReceiptEvidenceDoc[]> {
    const evidence = await this.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findMany(
        (candidate) =>
          candidate.receiptId === receiptId && candidate.deletedAt === null,
      );
    return [...evidence].sort(byCreatedAtDesc);
  }

  async insertEvidence(
    evidence: ReceiptEvidenceDoc,
  ): Promise<ReceiptEvidenceDoc> {
    return this.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .insert(evidence);
  }

  async updateEvidence(
    id: string,
    updater: (current: ReceiptEvidenceDoc) => ReceiptEvidenceDoc,
  ): Promise<ReceiptEvidenceDoc> {
    return this.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .update(id, updater);
  }

  async findReceiptCountsByRequestKey(
    requestKey: string,
  ): Promise<readonly ReceiptCountDoc[]> {
    return this.persistence
      .collection(COLLECTIONS.RECEIPT_COUNTS)
      .findMany((count) => count.operationKey === requestKey);
  }

  async findReceiptCountsForRequest(
    receiptId: string,
    requestKey: string,
  ): Promise<readonly ReceiptCountDoc[]> {
    return this.persistence
      .collection(COLLECTIONS.RECEIPT_COUNTS)
      .findMany(
        (count) =>
          count.receiptId === receiptId && count.operationKey === requestKey,
      );
  }

  async insertReceiptCount(count: ReceiptCountDoc): Promise<ReceiptCountDoc> {
    return this.persistence
      .collection(COLLECTIONS.RECEIPT_COUNTS)
      .insert(count);
  }

  async findReceivingRecordsByReceipt(
    receiptId: string,
  ): Promise<readonly ReceivingRecordDoc[]> {
    const records = await this.persistence
      .collection(COLLECTIONS.RECEIVING_RECORDS)
      .findMany((record) => record.receiptId === receiptId);
    return [...records].sort(
      (left, right) =>
        left.lotCode.localeCompare(right.lotCode) ||
        left.id.localeCompare(right.id),
    );
  }

  async findReceivingRecordsForRequest(
    receiptId: string,
    requestKey: string,
  ): Promise<readonly ReceivingRecordDoc[]> {
    const records = await this.persistence
      .collection(COLLECTIONS.RECEIVING_RECORDS)
      .findMany(
        (record) =>
          record.receiptId === receiptId && record.operationKey === requestKey,
      );
    return [...records].sort(
      (left, right) =>
        left.lotCode.localeCompare(right.lotCode) ||
        left.id.localeCompare(right.id),
    );
  }

  async insertReceivingRecord(
    record: ReceivingRecordDoc,
  ): Promise<ReceivingRecordDoc> {
    return this.persistence
      .collection(COLLECTIONS.RECEIVING_RECORDS)
      .insert(record);
  }

  async findDiscrepanciesByReceipt(
    receiptId: string,
  ): Promise<readonly InboundDiscrepancyDoc[]> {
    return this.persistence
      .collection(COLLECTIONS.INBOUND_DISCREPANCIES)
      .findMany((row) => row.receiptId === receiptId);
  }

  async findDiscrepanciesForRequest(
    receiptId: string,
    requestKey: string,
  ): Promise<readonly InboundDiscrepancyDoc[]> {
    const prefix = `${requestKey}:seller-notified:`;
    return this.persistence
      .collection(COLLECTIONS.INBOUND_DISCREPANCIES)
      .findMany(
        (row) =>
          row.receiptId === receiptId && row.operationKey.startsWith(prefix),
      );
  }

  async insertDiscrepancy(
    discrepancy: InboundDiscrepancyDoc,
  ): Promise<InboundDiscrepancyDoc> {
    return this.persistence
      .collection(COLLECTIONS.INBOUND_DISCREPANCIES)
      .insert(discrepancy);
  }

  async findPutawayTasksByOperationKey(
    operationKey: string,
  ): Promise<readonly PutawayTaskDoc[]> {
    return this.persistence
      .collection(COLLECTIONS.PUTAWAY_TASKS)
      .findMany((task) => task.operationKey === operationKey);
  }

  async findPutawayTasksByReceipt(
    receiptId: string,
  ): Promise<readonly PutawayTaskDoc[]> {
    const records = await this.persistence
      .collection(COLLECTIONS.RECEIVING_RECORDS)
      .findMany((record) => record.receiptId === receiptId);
    const recordIds = new Set(records.map((record) => record.id));
    return this.persistence
      .collection(COLLECTIONS.PUTAWAY_TASKS)
      .findMany((task) => recordIds.has(task.receivingRecordId));
  }

  async insertPutawayTask(task: PutawayTaskDoc): Promise<PutawayTaskDoc> {
    return this.persistence.collection(COLLECTIONS.PUTAWAY_TASKS).insert(task);
  }

  async findBinByCode(
    warehouseId: string,
    scannedCode: string,
  ): Promise<BinLocationDoc | null> {
    return this.persistence
      .collection(COLLECTIONS.BIN_LOCATIONS)
      .findOne(
        (bin) =>
          bin.warehouseId === warehouseId &&
          bin.isActive &&
          (bin.barcode === scannedCode || bin.code === scannedCode),
      );
  }

  async updateBin(
    id: string,
    updater: (current: BinLocationDoc) => BinLocationDoc,
  ): Promise<BinLocationDoc> {
    return this.persistence
      .collection(COLLECTIONS.BIN_LOCATIONS)
      .update(id, updater);
  }

  async findStocksByBinAndLots(
    warehouseId: string,
    binId: string,
    lotIds: readonly string[],
  ): Promise<readonly InventoryStockDoc[]> {
    const wanted = new Set(lotIds);
    return this.persistence
      .collection(COLLECTIONS.INVENTORY_STOCKS)
      .findMany(
        (stock) =>
          stock.warehouseId === warehouseId &&
          stock.binId === binId &&
          wanted.has(stock.lotId),
      );
  }

  async insertStock(stock: InventoryStockDoc): Promise<InventoryStockDoc> {
    return this.persistence
      .collection(COLLECTIONS.INVENTORY_STOCKS)
      .insert(stock);
  }

  async insertInventoryTransaction(
    transaction: InventoryTransactionDoc,
  ): Promise<InventoryTransactionDoc> {
    return this.persistence
      .collection(COLLECTIONS.INVENTORY_TRANSACTIONS)
      .insert(transaction);
  }

  async insertNotificationOutbox(
    row: NotificationOutboxDoc,
  ): Promise<NotificationOutboxDoc> {
    return this.persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .insert(row);
  }

  async findPendingSellerNotifications(
    limit: number,
  ): Promise<readonly NotificationOutboxDoc[]> {
    const rows = await this.persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .findMany(
        (row) =>
          row.publishedAt === null &&
          row.eventType === 'inbound.discrepancy.seller_notified',
      );
    return [...rows]
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .slice(0, limit);
  }

  async markOutboxPublished(
    id: string,
    publishedAt: string,
  ): Promise<NotificationOutboxDoc> {
    return this.persistence
      .collection(COLLECTIONS.NOTIFICATION_OUTBOX)
      .update(id, (current) => ({ ...current, publishedAt }));
  }
}
