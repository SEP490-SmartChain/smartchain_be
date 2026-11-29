import { createHash, randomUUID } from 'node:crypto';

export const COLLECTIONS = {
  INBOUND_SHIPMENTS: 'inbound_shipments',
  INBOUND_LINES: 'inbound_lines',
  INBOUND_RECEIPTS: 'inbound_receipts',
  RECEIPT_COUNTS: 'receipt_counts',
  RECEIVING_RECORDS: 'receiving_records',
  RECEIPT_EVIDENCE: 'receipt_evidence',
  INBOUND_DISCREPANCIES: 'inbound_discrepancies',
  PUTAWAY_TASKS: 'putaway_tasks',
  BIN_LOCATIONS: 'bin_locations',
  INVENTORY_STOCKS: 'inventory_stocks',
  INVENTORY_TRANSACTIONS: 'inventory_transactions',
  NOTIFICATION_OUTBOX: 'notification_outbox',
} as const;

export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];

export type InboundShipmentStatusType =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'ARRIVED'
  | 'RECEIVING'
  | 'READY_FOR_PUTAWAY'
  | 'COMPLETED'
  | 'DISCREPANCY_PENDING'
  | 'CANCELLED';

export type MobileInspectionOutcome = 'MATCHED' | 'DISCREPANCY';

export type DiscrepancyResolutionStatus =
  | 'OPEN'
  | 'AWAITING_SELLER_CONFIRMATION'
  | 'SELLER_CONFIRMED'
  | 'RESOLVED';

export type PhysicalStockState =
  | 'RECEIVING'
  | 'QUARANTINE'
  | 'SELLABLE'
  | 'DAMAGED'
  | 'DISPOSED';

export interface MobileActorPrincipal {
  readonly platformUserId: string;
  readonly actorScope: 'PLATFORM' | 'TENANT';
  readonly roles: readonly string[];
  readonly assignedWarehouseIds: readonly string[];
}

export interface InboundShipmentDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly sellerName: string;
  readonly warehouseId: string;
  readonly asnCode: string;
  readonly externalReference: string | null;
  readonly cartonLabelRefs: readonly string[];
  readonly cartonCount: number;
  readonly status: InboundShipmentStatusType;
  readonly expectedArrivalAt: string | null;
  readonly arrivedAt: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface InboundLineDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly inboundShipmentId: string;
  readonly lineNo: number;
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  /** BẤT BIẾN: Số lượng người bán khai báo (VD: 800), không bao giờ bị ghi đè bởi số thực nhận */
  readonly declaredQty: number;
  readonly declaredLotCode: string | null;
  readonly declaredExpiryOn: string | null;
  readonly unitWeightG: number;
  readonly unitVolumeM3: string;
}

export interface InboundReceiptDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly inboundShipmentId: string;
  readonly receivedByPlatformUserId: string;
  readonly operationKey: string;
  readonly status:
    | 'RECEIVING'
    | 'COUNTED'
    | 'AWAITING_SELLER_CONFIRMATION'
    | 'COMPLETED';
  readonly receivingRound: number;
  readonly version: number;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ReceiptEvidenceDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly receiptId: string;
  /** null = Video bằng chứng mở kiện & kiểm hàng chung cho toàn phiên nhận hàng */
  readonly receivingRecordId: string | null;
  readonly uploadedByPlatformUserId: string;
  readonly operationKey: string;
  readonly objectKey: string;
  readonly contentType:
    | 'video/mp4'
    | 'video/webm'
    | 'image/jpeg'
    | 'image/png'
    | 'image/webp';
  readonly fileSizeBytes: number;
  readonly sha256: string;
  readonly note: string;
  readonly receivingRound: number;
  readonly createdAt: string;
  readonly verifiedAt: string | null;
  readonly deletedAt: string | null;
}

export interface ReceiptCountDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly receiptId: string;
  readonly inboundLineId: string;
  readonly declaredQtySnapshot: number;
  readonly receivedQty: number;
  /** receivedQty - declaredQtySnapshot (VD: 750 - 800 = -50) */
  readonly varianceQty: number;
  readonly operationKey: string;
  readonly payloadHash: string;
  readonly countedByPlatformUserId: string;
  readonly countedAt: string;
  readonly receiptVersion: number;
  readonly receivingRound: number;
}

export interface ReceivingRecordDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly receiptId: string;
  readonly countId: string;
  readonly inboundLineId: string;
  readonly lotId: string;
  readonly lotCode: string;
  readonly receivedQty: number;
  readonly acceptedQty: number;
  readonly quarantinedQty: number;
  readonly rejectedQty: number;
  readonly qcState: 'PENDING' | 'APPROVED' | 'QUARANTINED_DISCREPANCY';
  readonly receivedByPlatformUserId: string;
  readonly receivedAt: string;
  readonly operationKey: string;
  readonly evidenceKey: string | null;
}

export interface InboundDiscrepancyDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly receiptId: string;
  readonly inboundLineId: string;
  readonly receivingRecordId: string | null;
  readonly discrepancyType: 'SHORTAGE' | 'OVERAGE' | 'DAMAGE';
  readonly declaredQty: number;
  readonly actualReceivedQty: number;
  /** Độ lệch tuyệt đối: Math.abs(actualReceivedQty - declaredQty) */
  readonly qty: number;
  readonly reason: string;
  readonly status: DiscrepancyResolutionStatus;
  readonly videoEvidenceId: string;
  readonly reportedByPlatformUserId: string;
  readonly sellerNotifiedAt: string | null;
  readonly sellerAcknowledgedAt: string | null;
  readonly operationKey: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BinLocationDoc {
  readonly id: string;
  readonly warehouseId: string;
  readonly zoneId: string;
  readonly zoneCode: string;
  readonly zoneType: 'RECEIVING' | 'STORAGE' | 'QUARANTINE';
  readonly code: string;
  readonly barcode: string;
  readonly isActive: boolean;
  readonly maxWeightG: number;
  readonly maxVolumeM3: string;
  readonly availableWeightG: number;
  readonly availableVolumeM3: string;
}

export interface PutawayTaskDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly receivingRecordId: string;
  readonly lotId: string;
  readonly fromBinId: string | null;
  readonly toBinId: string;
  readonly toBinCode: string;
  readonly qty: number;
  readonly confirmedQty: number;
  readonly status: 'OPEN' | 'ASSIGNED' | 'COMPLETED' | 'CANCELLED';
  readonly resultingStockState: 'SELLABLE' | 'QUARANTINE';
  readonly putawayByPlatformUserId: string;
  readonly putawayAt: string;
  readonly operationKey: string;
  readonly version: number;
}

export interface InventoryStockDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly binId: string;
  readonly lotId: string;
  readonly stockState: PhysicalStockState;
  readonly onHandQty: number;
  readonly reservedQty: number;
  readonly version: number;
  readonly updatedAt: string;
}

export interface InventoryTransactionDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly stockId: string;
  readonly binId: string;
  readonly lotId: string;
  readonly type: 'RECEIVE' | 'PUTAWAY';
  readonly onHandDelta: number;
  readonly refType: 'receiving_record' | 'putaway_task';
  readonly refId: string;
  readonly actorPlatformUserId: string;
  readonly operationKey: string;
  readonly createdAt: string;
}

export interface NotificationOutboxDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly eventType:
    | 'inbound.discrepancy.seller_notified'
    | 'inbound.receipt.completed';
  readonly aggregateId: string;
  readonly payloadJson: string;
  readonly operationKey: string;
  readonly createdAt: string;
  readonly publishedAt: string | null;
}

export interface CollectionMap {
  [COLLECTIONS.INBOUND_SHIPMENTS]: InboundShipmentDoc;
  [COLLECTIONS.INBOUND_LINES]: InboundLineDoc;
  [COLLECTIONS.INBOUND_RECEIPTS]: InboundReceiptDoc;
  [COLLECTIONS.RECEIPT_COUNTS]: ReceiptCountDoc;
  [COLLECTIONS.RECEIVING_RECORDS]: ReceivingRecordDoc;
  [COLLECTIONS.RECEIPT_EVIDENCE]: ReceiptEvidenceDoc;
  [COLLECTIONS.INBOUND_DISCREPANCIES]: InboundDiscrepancyDoc;
  [COLLECTIONS.PUTAWAY_TASKS]: PutawayTaskDoc;
  [COLLECTIONS.BIN_LOCATIONS]: BinLocationDoc;
  [COLLECTIONS.INVENTORY_STOCKS]: InventoryStockDoc;
  [COLLECTIONS.INVENTORY_TRANSACTIONS]: InventoryTransactionDoc;
  [COLLECTIONS.NOTIFICATION_OUTBOX]: NotificationOutboxDoc;
}

export interface CollectionPort<T> {
  findById(id: string): Promise<T | null>;
  findOne(predicate: (doc: T) => boolean): Promise<T | null>;
  findMany(predicate: (doc: T) => boolean): Promise<readonly T[]>;
  insert(doc: T): Promise<T>;
  update(id: string, updater: (current: T) => T): Promise<T>;
}

export interface ContentPersistence {
  collection<K extends keyof CollectionMap>(
    name: K,
  ): CollectionPort<CollectionMap[K]>;
  runInTransaction<R>(fn: (tx: ContentPersistence) => Promise<R>): Promise<R>;
}

// ============================================================================
// DTO Contracts (Shared Wire Format between Backend C03..C06 & Mobile C07..C10)
// ============================================================================

export interface MobileAsnLineDto {
  readonly inboundLineId: string;
  readonly lineNo: number;
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  readonly declaredQty: number;
  readonly declaredLotCode: string | null;
  readonly declaredExpiryOn: string | null;
  readonly receiptPolicy?: {
    readonly source:
      | 'SUBMITTED_SNAPSHOT'
      | 'LEGACY_LIVE'
      | 'APPROVED_ADJUSTMENT';
    readonly trackLot: boolean;
    readonly trackExpiry: boolean;
    readonly manufactureRequired: boolean;
    readonly shelfLifeDays: number | null;
    readonly minInboundShelfLifePct: number;
  };
}

export interface MobileAsnLookupResponseDto {
  readonly asnId: string;
  readonly asnCode: string;
  readonly externalReference: string | null;
  readonly sellerName: string;
  readonly warehouseId: string;
  readonly status: InboundShipmentStatusType;
  readonly cartonCount: number;
  readonly asnVersion: number;
  readonly receiptId: string | null;
  readonly receiptVersion: number | null;
  readonly lines: readonly MobileAsnLineDto[];
}

export interface StartMobileInspectionDto {
  readonly operationKey: string;
  readonly expectedAsnVersion: number;
}

export interface MobileInspectionSessionDto {
  readonly asnId: string;
  readonly asnCode: string;
  readonly sellerName: string;
  readonly receiptId: string;
  readonly receiptVersion: number;
  readonly receivingRound: number;
  readonly status: InboundReceiptDoc['status'];
  readonly startedAt: string;
  readonly lines: readonly MobileAsnLineDto[];
}

export interface PresignMobileVideoDto {
  readonly operationKey: string;
  readonly contentType: 'video/mp4' | 'video/webm';
  readonly fileSizeBytes: number;
  readonly sha256: string;
  readonly note?: string;
  readonly expectedRound?: number;
}

export interface PresignMobileVideoResponseDto {
  readonly evidenceId: string;
  readonly uploadUrl: string;
  readonly method: 'PUT';
  readonly expiresInSeconds: number;
  readonly objectKey: string;
  /** Headers signed into uploadUrl; the client must send them verbatim. */
  readonly headers: Readonly<Record<string, string>>;
}

export interface ConfirmMobileVideoResponseDto {
  readonly evidenceId: string;
  readonly receiptId: string;
  readonly contentType: ReceiptEvidenceDoc['contentType'];
  readonly fileSizeBytes: number;
  readonly sha256: string;
  readonly verifiedAt: string;
}

export interface SubmitMobileCountLineInput {
  readonly inboundLineId: string;
  readonly actualReceivedQty: number;
  readonly lotCode?: string;
  readonly manufacturedOn?: string | null;
  readonly expiresOn?: string | null;
  readonly lineNote?: string;
  readonly lots?: readonly {
    readonly lotCode?: string;
    readonly receivedQty: number;
    readonly manufacturedOn?: string;
    readonly expiresOn?: string;
  }[];
}

export interface SubmitMobileCountDto {
  readonly operationKey: string;
  readonly expectedReceiptVersion: number;
  readonly videoEvidenceId: string;
  readonly outcome: MobileInspectionOutcome;
  readonly discrepancyNote?: string;
  readonly lines: readonly SubmitMobileCountLineInput[];
}

export interface MobileCountLineResultDto {
  readonly inboundLineId: string;
  readonly receivingRecordId: string;
  readonly sku: string;
  readonly productName: string;
  readonly declaredQty: number;
  readonly receivedQty: number;
  readonly varianceQty: number;
  readonly discrepancyStatus: DiscrepancyResolutionStatus | 'NONE';
}

export interface MobileCountSubmissionResultDto {
  readonly requiresWarehouseReview?: boolean;
  readonly asnId: string;
  readonly receiptId: string;
  readonly receiptVersion: number;
  readonly outcome: MobileInspectionOutcome;
  readonly receiptStatus: InboundReceiptDoc['status'];
  readonly videoEvidenceId: string;
  readonly sellerNotified: boolean;
  readonly countedByUserId: string;
  readonly countedAt: string;
  readonly lines: readonly MobileCountLineResultDto[];
}

export interface MobileBinLookupResponseDto {
  readonly binId: string;
  readonly binCode: string;
  readonly barcode: string;
  readonly warehouseId: string;
  readonly zoneId: string;
  readonly zoneCode: string;
  readonly zoneType: BinLocationDoc['zoneType'];
  readonly availableWeightG: number;
  readonly availableVolumeM3: string;
}

export type MobilePutawayPreparationReason =
  | 'PLANNING'
  | 'PLANNING_FAILED'
  | 'COUNT_REQUIRED'
  | 'QC_REQUIRED'
  | 'STOCK_REQUIRED'
  | 'SOURCE_UNAVAILABLE'
  | 'CAPACITY_REQUIRED'
  | 'QUARANTINED'
  | 'INELIGIBLE'
  | 'TASK_ASSIGNED_TO_OTHER'
  | 'TASK_NOT_AVAILABLE'
  | 'NO_ACCEPTED_STOCK'
  | 'ALREADY_COMPLETED';

export interface MobilePutawayPreparationDto {
  readonly asnId: string;
  readonly receiptId: string;
  readonly receiptVersion: number;
  readonly status: 'READY' | 'WAITING' | 'BLOCKED' | 'NO_PUTAWAY';
  readonly reason: MobilePutawayPreparationReason | null;
}

export interface ConfirmMobilePutawayDto {
  readonly operationKey: string;
  readonly expectedReceiptVersion: number;
  readonly scannedBinCode: string;
}

export interface MobilePutawayLineEffectDto {
  readonly receivingRecordId: string;
  readonly putawayTaskId: string;
  readonly stockId: string;
  readonly lotId: string;
  readonly lotCode: string;
  readonly toBinId: string;
  readonly toBinCode: string;
  readonly putawayQty: number;
  readonly stockState: 'SELLABLE' | 'QUARANTINE';
}

export interface MobilePutawayCompletionDto {
  readonly asnId: string;
  readonly asnCode: string;
  readonly receiptId: string;
  readonly receiptVersion: number;
  readonly receiptStatus: InboundReceiptDoc['status'];
  readonly asnStatus: InboundShipmentStatusType;
  readonly binId: string;
  readonly binCode: string;
  readonly putawayByUserId: string;
  readonly putawayAt: string;
  readonly sellerNotificationQueued: boolean;
  readonly effects: readonly MobilePutawayLineEffectDto[];
}

// ============================================================================
// Standard Error & Helpers
// ============================================================================

export class MobileInboundDomainError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'MobileInboundDomainError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function newDocumentId(): string {
  return randomUUID();
}

export function contentHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function createdFields(nowIso: string) {
  return { createdAt: nowIso, updatedAt: nowIso, version: 1 } as const;
}

export function revisionedFields(currentVersion: number, nowIso: string) {
  return { version: currentVersion + 1, updatedAt: nowIso } as const;
}

export function assertRevision(
  actualVersion: number,
  expectedVersion: number,
): void {
  if (actualVersion !== expectedVersion) {
    throw new MobileInboundDomainError(
      409,
      'INBOUND.VERSION_CONFLICT',
      `Version conflict: expected ${expectedVersion}, actual ${actualVersion}`,
    );
  }
}

export function assertUuidV4(value: string, fieldName: string): void {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    throw new MobileInboundDomainError(
      400,
      'INBOUND.MOBILE_INVALID_INPUT',
      `Field ${fieldName} must be a valid UUIDv4.`,
    );
  }
}

export function assertWarehouseStaffScope(
  actor: MobileActorPrincipal,
  warehouseId: string,
): void {
  if (
    actor.actorScope !== 'PLATFORM' ||
    !actor.roles.includes('WAREHOUSE_STAFF') ||
    !actor.assignedWarehouseIds.includes(warehouseId)
  ) {
    throw new MobileInboundDomainError(
      403,
      'INBOUND.FORBIDDEN_WAREHOUSE_SCOPE',
      'Current assigned WAREHOUSE_STAFF access is required for this warehouse.',
    );
  }
}
