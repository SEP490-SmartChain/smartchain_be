import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import { Injectable, Optional } from '@nestjs/common';
import {
  ActorScope,
  InboundShipmentStatus,
  InventoryTransactionType,
  LotStatus,
  OutboxStatus,
  PutawayTaskKind,
  PutawayTaskStatus,
  Prisma,
  ReceivingQCState,
  StockState,
  WarehouseZoneType,
} from '@prisma/client';

import { PrismaService } from '@orca/db';

import {
  MobileInboundDomainError,
  type BinLocationDoc,
  type InboundDiscrepancyDoc,
  type InboundLineDoc,
  type InboundReceiptDoc,
  type InboundShipmentDoc,
  type InventoryStockDoc,
  type InventoryTransactionDoc,
  type MobileActorPrincipal,
  type NotificationOutboxDoc,
  type PhysicalStockState,
  type PutawayTaskDoc,
  type ReceiptCountDoc,
  type ReceiptEvidenceDoc,
  type ReceivingRecordDoc,
} from '../shared';
import type { MobileInboundRepository } from './mobile-inbound.repository';

export interface MobileInboundPrismaScope {
  readonly warehouseId: string;
  readonly actor: MobileActorPrincipal;
}

interface MobileInboundPrismaContext extends MobileInboundPrismaScope {
  readonly tx: Prisma.TransactionClient | null;
}

const scopeStorage = new AsyncLocalStorage<MobileInboundPrismaContext>();

/**
 * Sets the warehouse/actor scope for the duration of one mobile-inbound HTTP
 * request. Every repository read/write then runs under a transaction-local
 * ORCA RLS context.
 */
export function runWithMobileInboundPrismaScope<T>(
  scope: MobileInboundPrismaScope,
  operation: () => Promise<T>,
): Promise<T> {
  return scopeStorage.run({ ...scope, tx: null }, operation);
}

function scopeMissing(): MobileInboundDomainError {
  return new MobileInboundDomainError(
    500,
    'INBOUND.PRISMA_SCOPE_MISSING',
    'Mobile inbound Prisma repository requires a warehouse actor scope.',
  );
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function isoRequired(value: Date): string {
  return value.toISOString();
}

function cartonRefs(value: Prisma.JsonValue): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function volumeFromDimensions(row: {
  readonly lengthCm: Prisma.Decimal;
  readonly widthCm: Prisma.Decimal;
  readonly heightCm: Prisma.Decimal;
}): string {
  const cubicCm =
    Number(row.lengthCm) * Number(row.widthCm) * Number(row.heightCm);
  return (cubicCm / 1_000_000).toFixed(6);
}

function shipmentStatusToDoc(
  status: InboundShipmentStatus,
): InboundShipmentDoc['status'] {
  switch (status) {
    case InboundShipmentStatus.DISCREPANCY:
      return 'DISCREPANCY_PENDING';
    case InboundShipmentStatus.DRAFT:
    case InboundShipmentStatus.SUBMITTED:
    case InboundShipmentStatus.ARRIVED:
    case InboundShipmentStatus.RECEIVING:
    case InboundShipmentStatus.READY_FOR_PUTAWAY:
    case InboundShipmentStatus.COMPLETED:
    case InboundShipmentStatus.CANCELLED:
      return status;
  }
}

function shipmentStatusToPrisma(
  status: InboundShipmentDoc['status'],
): InboundShipmentStatus {
  return status === 'DISCREPANCY_PENDING'
    ? InboundShipmentStatus.DISCREPANCY
    : status;
}

function qcStateToDoc(qc: ReceivingQCState): ReceivingRecordDoc['qcState'] {
  switch (qc) {
    case ReceivingQCState.APPROVED:
      return 'APPROVED';
    case ReceivingQCState.REVIEW_REQUIRED:
      return 'QUARANTINED_DISCREPANCY';
    case ReceivingQCState.PENDING:
      return 'PENDING';
  }
}

function qcStateToPrisma(
  state: ReceivingRecordDoc['qcState'],
): ReceivingQCState {
  switch (state) {
    case 'APPROVED':
      return ReceivingQCState.APPROVED;
    case 'QUARANTINED_DISCREPANCY':
      return ReceivingQCState.REVIEW_REQUIRED;
    case 'PENDING':
      return ReceivingQCState.PENDING;
  }
}

function stockStateToDoc(state: StockState): PhysicalStockState {
  switch (state) {
    case StockState.RECEIVING:
      return 'RECEIVING';
    case StockState.SELLABLE:
      return 'SELLABLE';
    case StockState.QUARANTINE:
      return 'QUARANTINE';
  }
}

function stockStateToPrisma(state: PhysicalStockState): StockState {
  switch (state) {
    case 'RECEIVING':
      return StockState.RECEIVING;
    case 'SELLABLE':
      return StockState.SELLABLE;
    case 'QUARANTINE':
    case 'DAMAGED':
    case 'DISPOSED':
      return StockState.QUARANTINE;
  }
}

function zoneTypeToDoc(type: WarehouseZoneType): BinLocationDoc['zoneType'] {
  switch (type) {
    case WarehouseZoneType.RECEIVING:
      return 'RECEIVING';
    case WarehouseZoneType.STORAGE:
      return 'STORAGE';
    case WarehouseZoneType.QUARANTINE:
      return 'QUARANTINE';
    case WarehouseZoneType.PACKING:
      throw new MobileInboundDomainError(
        422,
        'INBOUND.PRISMA_UNSUPPORTED_ZONE_TYPE',
        'Packing zones cannot be used as mobile putaway destinations.',
      );
  }
}

function discrepancyTypeToDoc(
  value: string,
): InboundDiscrepancyDoc['discrepancyType'] {
  if (value === 'OVERAGE' || value === 'DAMAGE') return value;
  return 'SHORTAGE';
}

function discrepancyStatusToDoc(
  value: string,
): InboundDiscrepancyDoc['status'] {
  if (value === 'AWAITING_SELLER_CONFIRMATION') {
    return 'AWAITING_SELLER_CONFIRMATION';
  }
  if (value === 'SELLER_CONFIRMED' || value === 'RESOLVED') return value;
  return 'OPEN';
}

function putawayState(
  value: PhysicalStockState,
): PutawayTaskDoc['resultingStockState'] {
  return value === 'SELLABLE' ? 'SELLABLE' : 'QUARANTINE';
}

function taskStatusToDoc(status: PutawayTaskStatus): PutawayTaskDoc['status'] {
  switch (status) {
    case PutawayTaskStatus.OPEN:
      return 'OPEN';
    case PutawayTaskStatus.ASSIGNED:
      return 'ASSIGNED';
    case PutawayTaskStatus.COMPLETED:
      return 'COMPLETED';
    case PutawayTaskStatus.CANCELLED:
      return 'CANCELLED';
  }
}

function outboxEventTypeToDoc(
  value: string,
): NotificationOutboxDoc['eventType'] | null {
  if (value === 'inbound.discrepancy.seller_notified') return value;
  if (value === 'inbound.receipt.completed') return value;
  return null;
}

const shipmentInclude = {
  orcaTenant: { select: { name: true } },
} satisfies Prisma.InboundShipmentInclude;
type ShipmentRow = Prisma.InboundShipmentGetPayload<{
  include: typeof shipmentInclude;
}>;

const lineInclude = {
  orcaProduct: {
    select: {
      sku: true,
      name: true,
      weightG: true,
      lengthCm: true,
      widthCm: true,
      heightCm: true,
    },
  },
} satisfies Prisma.InboundLineInclude;
type LineRow = Prisma.InboundLineGetPayload<{ include: typeof lineInclude }>;

const countInclude = {
  inboundLine: { select: { declaredQty: true } },
} satisfies Prisma.ReceiptCountInclude;
type CountRow = Prisma.ReceiptCountGetPayload<{
  include: typeof countInclude;
}>;

const recordInclude = {
  orcaLot: { select: { lotCode: true } },
  orcaInboundLine: { select: { declaredQty: true, productId: true } },
} satisfies Prisma.ReceivingRecordInclude;
type RecordRow = Prisma.ReceivingRecordGetPayload<{
  include: typeof recordInclude;
}>;

const discrepancyInclude = {
  inboundLine: { select: { declaredQty: true } },
  line: { select: { receivedQty: true, evidenceKey: true } },
} satisfies Prisma.InboundDiscrepancyInclude;
type DiscrepancyRow = Prisma.InboundDiscrepancyGetPayload<{
  include: typeof discrepancyInclude;
}>;

const taskInclude = {
  orcaToBin: { select: { code: true } },
} satisfies Prisma.PutawayTaskInclude;
type TaskRow = Prisma.PutawayTaskGetPayload<{ include: typeof taskInclude }>;

const binInclude = {
  orcaZone: { select: { code: true, zoneType: true } },
} satisfies Prisma.BinLocationInclude;
type BinRow = Prisma.BinLocationGetPayload<{ include: typeof binInclude }>;

@Injectable()
export class PrismaMobileInboundRepository implements MobileInboundRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly transaction?: Prisma.TransactionClient,
  ) {}

  async runInTransaction<T>(
    fn: (repository: MobileInboundRepository) => Promise<T>,
  ): Promise<T> {
    if (this.transaction) {
      return fn(this);
    }
    const scope = scopeStorage.getStore();
    if (!scope) {
      throw scopeMissing();
    }
    return this.withScopeTransaction(scope, 'mobile_inbound.update', (tx) => {
      const repository = new PrismaMobileInboundRepository(this.prisma, tx);
      return scopeStorage.run({ ...scope, tx }, () => fn(repository));
    });
  }

  async findShipmentByCode(
    warehouseId: string,
    code: string,
  ): Promise<InboundShipmentDoc | null> {
    return this.read(async (tx) => {
      const rows = await tx.inboundShipment.findMany({
        where: {
          warehouseId,
          status: {
            notIn: [
              InboundShipmentStatus.DRAFT,
              InboundShipmentStatus.CANCELLED,
            ],
          },
        },
        include: shipmentInclude,
      });
      const match =
        rows.find((row) => row.asnCode === code) ??
        rows.find((row) => row.externalReference === code) ??
        rows.find((row) => cartonRefs(row.cartonLabelRefs).includes(code));
      return match ? this.toShipment(match) : null;
    });
  }

  async findShipmentById(
    warehouseId: string,
    asnId: string,
  ): Promise<InboundShipmentDoc | null> {
    return this.read(async (tx) => {
      const row = await tx.inboundShipment.findFirst({
        where: { id: asnId, warehouseId },
        include: shipmentInclude,
      });
      return row ? this.toShipment(row) : null;
    });
  }

  async updateShipment(
    id: string,
    updater: (current: InboundShipmentDoc) => InboundShipmentDoc,
  ): Promise<InboundShipmentDoc> {
    return this.write(async (tx) => {
      const row = await tx.inboundShipment.findUnique({
        where: { id },
        include: shipmentInclude,
      });
      if (!row) {
        throw new MobileInboundDomainError(
          404,
          'INBOUND.ASN_NOT_FOUND',
          'Không tìm thấy phiếu gửi hàng',
          { asnId: id },
        );
      }
      const current = this.toShipment(row);
      const next = updater(current);
      await tx.inboundShipment.update({
        where: { id },
        data: {
          status: shipmentStatusToPrisma(next.status),
          externalReference: next.externalReference,
          cartonLabelRefs: [...next.cartonLabelRefs],
          cartonCount: next.cartonCount,
          expectedArrivalAt: next.expectedArrivalAt
            ? new Date(next.expectedArrivalAt)
            : null,
          arrivedAt: next.arrivedAt ? new Date(next.arrivedAt) : null,
          version: next.version,
          updatedAt: new Date(next.updatedAt),
        },
      });
      return next;
    });
  }

  async findLinesByShipment(asnId: string): Promise<readonly InboundLineDoc[]> {
    return this.read(async (tx) => {
      const rows = await tx.inboundLine.findMany({
        where: { inboundShipmentId: asnId },
        include: lineInclude,
        orderBy: { lineNo: 'asc' },
      });
      return rows.map((row) => this.toLine(row));
    });
  }

  async findLineById(lineId: string): Promise<InboundLineDoc | null> {
    return this.read(async (tx) => {
      const row = await tx.inboundLine.findFirst({
        where: { id: lineId },
        include: lineInclude,
      });
      return row ? this.toLine(row) : null;
    });
  }

  async findLatestReceipt(asnId: string): Promise<InboundReceiptDoc | null> {
    return this.read(async (tx) => {
      const row = await tx.inboundReceipt.findFirst({
        where: { inboundShipmentId: asnId },
        orderBy: { receivingRound: 'desc' },
      });
      return row ? this.toReceipt(row) : null;
    });
  }

  async findReceivingReceipt(asnId: string): Promise<InboundReceiptDoc | null> {
    return this.read(async (tx) => {
      const row = await tx.inboundReceipt.findFirst({
        where: { inboundShipmentId: asnId, status: 'RECEIVING' },
        orderBy: { receivingRound: 'desc' },
      });
      return row ? this.toReceipt(row) : null;
    });
  }

  async findReceiptById(receiptId: string): Promise<InboundReceiptDoc | null> {
    return this.read(async (tx) => {
      const row = await tx.inboundReceipt.findUnique({
        where: { id: receiptId },
      });
      return row ? this.toReceipt(row) : null;
    });
  }

  async findReceiptByOperationKey(
    operationKey: string,
  ): Promise<InboundReceiptDoc | null> {
    return this.read(async (tx) => {
      const row = await tx.inboundReceipt.findFirst({
        where: { operationKey },
      });
      return row ? this.toReceipt(row) : null;
    });
  }

  async findReceiptsByShipment(
    asnId: string,
  ): Promise<readonly InboundReceiptDoc[]> {
    return this.read(async (tx) => {
      const rows = await tx.inboundReceipt.findMany({
        where: { inboundShipmentId: asnId },
        orderBy: { receivingRound: 'desc' },
      });
      return rows.map((row) => this.toReceipt(row));
    });
  }

  async insertReceipt(receipt: InboundReceiptDoc): Promise<InboundReceiptDoc> {
    return this.write(async (tx) => {
      const row = await tx.inboundReceipt.create({
        data: {
          id: receipt.id,
          tenantId: receipt.tenantId,
          warehouseId: receipt.warehouseId,
          inboundShipmentId: receipt.inboundShipmentId,
          receivedByPlatformUserId: receipt.receivedByPlatformUserId,
          operationKey: receipt.operationKey,
          status: receipt.status,
          receivingRound: receipt.receivingRound,
          version: receipt.version,
          startedAt: new Date(receipt.startedAt),
          completedAt: receipt.completedAt
            ? new Date(receipt.completedAt)
            : null,
          createdAt: new Date(receipt.createdAt),
          updatedAt: new Date(receipt.updatedAt),
        },
      });
      return this.toReceipt(row);
    });
  }

  async updateReceipt(
    id: string,
    updater: (current: InboundReceiptDoc) => InboundReceiptDoc,
  ): Promise<InboundReceiptDoc> {
    return this.write(async (tx) => {
      const row = await tx.inboundReceipt.findUnique({ where: { id } });
      if (!row) {
        throw new MobileInboundDomainError(
          409,
          'INBOUND.RECEIPT_STATE_INVALID',
          'Phiên nhận hàng không còn tồn tại.',
          { receiptId: id },
        );
      }
      const next = updater(this.toReceipt(row));
      await tx.inboundReceipt.update({
        where: { id },
        data: {
          status: next.status,
          completedAt: next.completedAt ? new Date(next.completedAt) : null,
          version: next.version,
          updatedAt: new Date(next.updatedAt),
        },
      });
      return next;
    });
  }

  async findEvidenceByOperationKey(
    operationKey: string,
  ): Promise<ReceiptEvidenceDoc | null> {
    return this.read(async (tx) => {
      const row = await tx.receiptEvidence.findFirst({
        where: { operationKey, deletedAt: null },
      });
      return row ? this.toEvidence(row) : null;
    });
  }

  async findEvidenceForReceipt(
    receiptId: string,
    evidenceId: string,
  ): Promise<ReceiptEvidenceDoc | null> {
    return this.read(async (tx) => {
      const row = await tx.receiptEvidence.findFirst({
        where: { id: evidenceId, receiptId, deletedAt: null },
      });
      return row ? this.toEvidence(row) : null;
    });
  }

  async listEvidenceForReceipt(
    receiptId: string,
  ): Promise<readonly ReceiptEvidenceDoc[]> {
    return this.read(async (tx) => {
      const rows = await tx.receiptEvidence.findMany({
        where: { receiptId, deletedAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      return rows.map((row) => this.toEvidence(row));
    });
  }

  async insertEvidence(
    evidence: ReceiptEvidenceDoc,
  ): Promise<ReceiptEvidenceDoc> {
    return this.write(async (tx) => {
      const row = await tx.receiptEvidence.create({
        data: {
          id: evidence.id,
          tenantId: evidence.tenantId,
          warehouseId: evidence.warehouseId,
          receiptId: evidence.receiptId,
          receivingRecordId: evidence.receivingRecordId,
          uploadedByPlatformUserId: evidence.uploadedByPlatformUserId,
          operationKey: evidence.operationKey,
          objectKey: evidence.objectKey,
          contentType: evidence.contentType,
          fileSizeBytes: evidence.fileSizeBytes,
          sha256: evidence.sha256,
          note: evidence.note,
          receivingRound: evidence.receivingRound,
          createdAt: new Date(evidence.createdAt),
          verifiedAt: evidence.verifiedAt
            ? new Date(evidence.verifiedAt)
            : null,
          deletedAt: evidence.deletedAt ? new Date(evidence.deletedAt) : null,
        },
      });
      return this.toEvidence(row);
    });
  }

  async updateEvidence(
    id: string,
    updater: (current: ReceiptEvidenceDoc) => ReceiptEvidenceDoc,
  ): Promise<ReceiptEvidenceDoc> {
    return this.write(async (tx) => {
      const row = await tx.receiptEvidence.findUnique({ where: { id } });
      if (!row) {
        throw new MobileInboundDomainError(
          404,
          'INBOUND.VIDEO_EVIDENCE_NOT_FOUND',
          'Không tìm thấy video bằng chứng cho phiên nhận hàng này.',
          { evidenceId: id },
        );
      }
      const next = updater(this.toEvidence(row));
      await tx.receiptEvidence.update({
        where: { id },
        data: {
          verifiedAt: next.verifiedAt ? new Date(next.verifiedAt) : null,
          deletedAt: next.deletedAt ? new Date(next.deletedAt) : null,
        },
      });
      return next;
    });
  }

  async findReceiptCountsByRequestKey(
    requestKey: string,
  ): Promise<readonly ReceiptCountDoc[]> {
    return this.read(async (tx) => {
      const rows = await tx.receiptCount.findMany({
        where: { requestOperationKey: requestKey },
        include: countInclude,
      });
      return rows.map((row) => this.toCount(row));
    });
  }

  async findReceiptCountsForRequest(
    receiptId: string,
    requestKey: string,
  ): Promise<readonly ReceiptCountDoc[]> {
    return this.read(async (tx) => {
      const rows = await tx.receiptCount.findMany({
        where: { receiptId, requestOperationKey: requestKey },
        include: countInclude,
      });
      return rows.map((row) => this.toCount(row));
    });
  }

  async insertReceiptCount(count: ReceiptCountDoc): Promise<ReceiptCountDoc> {
    return this.write(async (tx) => {
      const row = await tx.receiptCount.create({
        data: {
          id: count.id,
          tenantId: count.tenantId,
          warehouseId: count.warehouseId,
          receiptId: count.receiptId,
          inboundLineId: count.inboundLineId,
          receivedQty: count.receivedQty,
          operationKey: randomUUID(),
          requestOperationKey: count.operationKey,
          payloadHash: count.payloadHash,
          countedByPlatformUserId: count.countedByPlatformUserId,
          countedAt: new Date(count.countedAt),
          receiptVersion: count.receiptVersion,
          receivingRound: count.receivingRound,
        },
        include: countInclude,
      });
      return this.toCount(row);
    });
  }

  async findReceivingRecordsByReceipt(
    receiptId: string,
  ): Promise<readonly ReceivingRecordDoc[]> {
    return this.read(async (tx) => {
      const rows = await tx.receivingRecord.findMany({
        where: { receiptId },
        include: recordInclude,
      });
      return rows
        .map((row) => this.toRecord(row))
        .sort(
          (left, right) =>
            left.lotCode.localeCompare(right.lotCode) ||
            left.id.localeCompare(right.id),
        );
    });
  }

  async findReceivingRecordsForRequest(
    receiptId: string,
    requestKey: string,
  ): Promise<readonly ReceivingRecordDoc[]> {
    return this.read(async (tx) => {
      const rows = await tx.receivingRecord.findMany({
        where: { receiptId, requestOperationKey: requestKey },
        include: recordInclude,
      });
      return rows
        .map((row) => this.toRecord(row))
        .sort(
          (left, right) =>
            left.lotCode.localeCompare(right.lotCode) ||
            left.id.localeCompare(right.id),
        );
    });
  }

  async insertReceivingRecord(
    record: ReceivingRecordDoc,
  ): Promise<ReceivingRecordDoc> {
    return this.write(async (tx) => {
      const line = await tx.inboundLine.findFirst({
        where: {
          id: record.inboundLineId,
          tenantId: record.tenantId,
          warehouseId: record.warehouseId,
        },
        select: { productId: true },
      });
      if (!line) {
        throw new MobileInboundDomainError(
          409,
          'INBOUND.RECEIPT_STATE_INVALID',
          'Không tìm thấy dòng hàng tương ứng của phiếu nhận.',
          { inboundLineId: record.inboundLineId },
        );
      }
      const existingLot =
        (await tx.productLot.findFirst({
          where: { id: record.lotId, tenantId: record.tenantId },
          select: { id: true },
        })) ??
        (await tx.productLot.findFirst({
          where: {
            tenantId: record.tenantId,
            productId: line.productId,
            lotCode: record.lotCode,
          },
          select: { id: true },
        }));
      const lotId = existingLot?.id ?? record.lotId;
      if (!existingLot) {
        await tx.productLot.create({
          data: {
            id: lotId,
            tenantId: record.tenantId,
            productId: line.productId,
            lotCode: record.lotCode,
            status:
              record.qcState === 'APPROVED'
                ? LotStatus.SELLABLE
                : LotStatus.QUARANTINE,
            firstReceivedAt: new Date(record.receivedAt),
          },
        });
      }
      const row = await tx.receivingRecord.create({
        data: {
          id: record.id,
          tenantId: record.tenantId,
          warehouseId: record.warehouseId,
          receiptId: record.receiptId,
          countId: record.countId,
          inboundLineId: record.inboundLineId,
          lotId,
          receivedQty: record.receivedQty,
          acceptedQty: record.acceptedQty,
          quarantinedQty: record.quarantinedQty,
          rejectedQty: record.rejectedQty,
          qcState: qcStateToPrisma(record.qcState),
          receivedByPlatformUserId: record.receivedByPlatformUserId,
          receivedAt: new Date(record.receivedAt),
          operationKey: randomUUID(),
          requestOperationKey: record.operationKey,
          evidenceKey: record.evidenceKey,
          createdAt: new Date(record.receivedAt),
          updatedAt: new Date(record.receivedAt),
        },
        include: recordInclude,
      });
      return this.toRecord(row);
    });
  }

  async findDiscrepanciesByReceipt(
    receiptId: string,
  ): Promise<readonly InboundDiscrepancyDoc[]> {
    return this.read(async (tx) => {
      const rows = await tx.inboundDiscrepancy.findMany({
        where: { receiptId },
        include: discrepancyInclude,
      });
      return rows.map((row) => this.toDiscrepancy(row));
    });
  }

  async findDiscrepanciesForRequest(
    receiptId: string,
    requestKey: string,
  ): Promise<readonly InboundDiscrepancyDoc[]> {
    return this.read(async (tx) => {
      const rows = await tx.inboundDiscrepancy.findMany({
        where: {
          receiptId,
          operationKey: { startsWith: `${requestKey}:seller-notified:` },
        },
        include: discrepancyInclude,
      });
      return rows.map((row) => this.toDiscrepancy(row));
    });
  }

  async insertDiscrepancy(
    discrepancy: InboundDiscrepancyDoc,
  ): Promise<InboundDiscrepancyDoc> {
    return this.write(async (tx) => {
      const receipt = await tx.inboundReceipt.findUnique({
        where: { id: discrepancy.receiptId },
        select: { version: true, receivingRound: true },
      });
      const row = await tx.inboundDiscrepancy.create({
        data: {
          id: discrepancy.id,
          tenantId: discrepancy.tenantId,
          warehouseId: discrepancy.warehouseId,
          receiptId: discrepancy.receiptId,
          inboundLineId: discrepancy.inboundLineId,
          receivingRecordId: discrepancy.receivingRecordId,
          discrepancyType: discrepancy.discrepancyType,
          qty: discrepancy.qty,
          reason: discrepancy.reason,
          status: discrepancy.status,
          reportedByPlatformUserId: discrepancy.reportedByPlatformUserId,
          operationKey: discrepancy.operationKey,
          version: discrepancy.version,
          receiptVersion: receipt?.version ?? 1,
          receivingRound: receipt?.receivingRound ?? 1,
          createdAt: new Date(discrepancy.createdAt),
          updatedAt: new Date(discrepancy.updatedAt),
        },
        include: discrepancyInclude,
      });
      return this.toDiscrepancy(row);
    });
  }

  async findPutawayTasksByOperationKey(
    operationKey: string,
  ): Promise<readonly PutawayTaskDoc[]> {
    return this.read(async (tx) => {
      const rows = await tx.putawayTask.findMany({
        where: { requestOperationKey: operationKey },
        include: taskInclude,
      });
      if (rows.length === 0) return [];
      const binIds = [...new Set(rows.map((row) => row.toBinId))];
      const lotIds = [...new Set(rows.map((row) => row.lotId))];
      const context = scopeStorage.getStore();
      const stocks = await tx.inventoryStock.findMany({
        where: {
          binId: { in: binIds },
          lotId: { in: lotIds },
          ...(context ? { warehouseId: context.warehouseId } : {}),
        },
      });
      const states = new Map(
        stocks
          .filter((stock) => stock.binId !== null && stock.lotId !== null)
          .map((stock) => [
            `${stock.binId ?? ''}:${stock.lotId ?? ''}`,
            stockStateToDoc(stock.stockState),
          ]),
      );
      return rows.map((row) =>
        this.toTask(
          row,
          putawayState(states.get(`${row.toBinId}:${row.lotId}`) ?? 'SELLABLE'),
        ),
      );
    });
  }

  async findPutawayTasksByReceipt(
    receiptId: string,
  ): Promise<readonly PutawayTaskDoc[]> {
    return this.read(async (tx) => {
      const records = await tx.receivingRecord.findMany({
        where: { receiptId },
        select: { id: true },
      });
      if (records.length === 0) return [];
      const rows = await tx.putawayTask.findMany({
        where: { receivingRecordId: { in: records.map((row) => row.id) } },
        include: taskInclude,
      });
      const binIds = [...new Set(rows.map((row) => row.toBinId))];
      const lotIds = [...new Set(rows.map((row) => row.lotId))];
      const context = scopeStorage.getStore();
      const stocks = await tx.inventoryStock.findMany({
        where: {
          binId: { in: binIds },
          lotId: { in: lotIds },
          ...(context ? { warehouseId: context.warehouseId } : {}),
        },
      });
      const states = new Map(
        stocks
          .filter((stock) => stock.binId !== null && stock.lotId !== null)
          .map((stock) => [
            `${stock.binId ?? ''}:${stock.lotId ?? ''}`,
            stockStateToDoc(stock.stockState),
          ]),
      );
      return rows.map((row) =>
        this.toTask(
          row,
          putawayState(states.get(`${row.toBinId}:${row.lotId}`) ?? 'SELLABLE'),
        ),
      );
    });
  }

  async insertPutawayTask(task: PutawayTaskDoc): Promise<PutawayTaskDoc> {
    return this.write(async (tx) => {
      const row = await tx.putawayTask.create({
        data: {
          id: task.id,
          tenantId: task.tenantId,
          warehouseId: task.warehouseId,
          taskKind: PutawayTaskKind.INBOUND,
          sourceRefType: 'receiving_record',
          sourceRefId: task.receivingRecordId,
          lotId: task.lotId,
          fromBinId: task.fromBinId,
          toBinId: task.toBinId,
          qty: task.qty,
          confirmedQty: task.confirmedQty,
          status: PutawayTaskStatus.COMPLETED,
          operationKey: randomUUID(),
          requestOperationKey: task.operationKey,
          receivingRecordId: task.receivingRecordId,
          assignedToPlatformUserId: task.putawayByPlatformUserId,
          createdAt: new Date(task.putawayAt),
          updatedAt: new Date(task.putawayAt),
        },
        include: taskInclude,
      });
      return this.toTask(row, task.resultingStockState);
    });
  }

  async findBinByCode(
    warehouseId: string,
    scannedCode: string,
  ): Promise<BinLocationDoc | null> {
    return this.read(async (tx) => {
      const row = await tx.binLocation.findFirst({
        where: {
          warehouseId,
          isActive: true,
          OR: [{ barcode: scannedCode }, { code: scannedCode }],
        },
        include: binInclude,
      });
      if (!row) return null;
      return this.toBin(tx, row);
    });
  }

  async updateBin(
    id: string,
    updater: (current: BinLocationDoc) => BinLocationDoc,
  ): Promise<BinLocationDoc> {
    return this.write(async (tx) => {
      const row = await tx.binLocation.findUnique({
        where: { id },
        include: binInclude,
      });
      if (!row) {
        throw new MobileInboundDomainError(
          404,
          'INBOUND.BIN_NOT_FOUND',
          'Không tìm thấy vị trí kệ kho',
          { binId: id },
        );
      }
      // Capacity is derived from InventoryStock rows; there is no writable
      // available_* column. Apply the updater for the response shape only.
      return updater(await this.toBin(tx, row));
    });
  }

  async findStocksByBinAndLots(
    warehouseId: string,
    binId: string,
    lotIds: readonly string[],
  ): Promise<readonly InventoryStockDoc[]> {
    return this.read(async (tx) => {
      const rows = await tx.inventoryStock.findMany({
        where: { warehouseId, binId, lotId: { in: [...lotIds] } },
      });
      return rows.map((row) => this.toStock(row));
    });
  }

  async insertStock(stock: InventoryStockDoc): Promise<InventoryStockDoc> {
    return this.write(async (tx) => {
      const lot = await tx.productLot.findFirst({
        where: { id: stock.lotId, tenantId: stock.tenantId },
        include: {
          orcaProduct: {
            select: {
              weightG: true,
              lengthCm: true,
              widthCm: true,
              heightCm: true,
            },
          },
        },
      });
      if (!lot) {
        throw new MobileInboundDomainError(
          409,
          'INBOUND.RECEIPT_STATE_INVALID',
          'Không tìm thấy lô hàng tương ứng của phiếu nhận.',
          { lotId: stock.lotId },
        );
      }
      const existing = await tx.inventoryStock.findFirst({
        where: {
          tenantId: stock.tenantId,
          productId: lot.productId,
          lotId: stock.lotId,
          binId: stock.binId,
          warehouseId: stock.warehouseId,
        },
      });
      if (existing) {
        const desiredState = stockStateToPrisma(stock.stockState);
        const updated = await tx.inventoryStock.update({
          where: { id: existing.id },
          data: {
            stockState:
              existing.stockState === StockState.QUARANTINE ||
              desiredState === StockState.QUARANTINE
                ? StockState.QUARANTINE
                : desiredState,
            onHandQty: { increment: stock.onHandQty },
            reservedQty: { increment: stock.reservedQty },
            version: { increment: 1 },
            unitWeightG: existing.unitWeightG ?? lot.orcaProduct.weightG,
            unitVolumeM3:
              existing.unitVolumeM3 ?? volumeFromDimensions(lot.orcaProduct),
            updatedAt: new Date(stock.updatedAt),
          },
        });
        return this.toStock(updated);
      }
      const row = await tx.inventoryStock.create({
        data: {
          id: stock.id,
          tenantId: stock.tenantId,
          warehouseId: stock.warehouseId,
          productId: lot.productId,
          binId: stock.binId,
          lotId: stock.lotId,
          stockState: stockStateToPrisma(stock.stockState),
          onHandQty: stock.onHandQty,
          reservedQty: stock.reservedQty,
          version: stock.version,
          unitWeightG: lot.orcaProduct.weightG,
          unitVolumeM3: volumeFromDimensions(lot.orcaProduct),
          updatedAt: new Date(stock.updatedAt),
        },
      });
      return this.toStock(row);
    });
  }

  async insertInventoryTransaction(
    transaction: InventoryTransactionDoc,
  ): Promise<InventoryTransactionDoc> {
    return this.write(async (tx) => {
      const stock = await tx.inventoryStock.findUnique({
        where: { id: transaction.stockId },
      });
      if (!stock) {
        throw new MobileInboundDomainError(
          409,
          'INBOUND.RECEIPT_STATE_INVALID',
          'Không tìm thấy tồn kho để ghi giao dịch.',
          { stockId: transaction.stockId },
        );
      }
      await tx.inventoryTransaction.create({
        data: {
          id: transaction.id,
          tenantId: transaction.tenantId,
          warehouseId: transaction.warehouseId,
          productId: stock.productId,
          stockId: transaction.stockId,
          binId: transaction.binId,
          lotId: transaction.lotId,
          type: InventoryTransactionType.PUTAWAY,
          onHandDelta: transaction.onHandDelta,
          reservedDelta: 0,
          onHandAfter: stock.onHandQty,
          reservedAfter: stock.reservedQty,
          refType: transaction.refType,
          refId: transaction.refId,
          actorScope: ActorScope.PLATFORM,
          actorPlatformUserId: transaction.actorPlatformUserId,
          operationKey: transaction.operationKey,
          createdAt: new Date(transaction.createdAt),
        },
      });
      return transaction;
    });
  }

  async insertNotificationOutbox(
    row: NotificationOutboxDoc,
  ): Promise<NotificationOutboxDoc> {
    return this.write(async (tx) => {
      await tx.outboxEvent.create({
        data: {
          id: row.id,
          tenantId: row.tenantId,
          warehouseId: row.warehouseId,
          ownerScope: ActorScope.PLATFORM,
          aggregateType: 'inbound_discrepancy',
          aggregateId: row.aggregateId,
          type: row.eventType,
          payload: JSON.parse(row.payloadJson) as Prisma.InputJsonValue,
          status: OutboxStatus.PENDING,
          publishedAt: row.publishedAt ? new Date(row.publishedAt) : null,
          createdAt: new Date(row.createdAt),
          schemaVersion: 1,
        },
      });
      return row;
    });
  }

  async findPendingSellerNotifications(
    limit: number,
  ): Promise<readonly NotificationOutboxDoc[]> {
    const context = scopeStorage.getStore();
    if (!context) {
      // Seller notification scheduling is a SYSTEM job, not a warehouse request.
      return this.prisma.withSystemJobContext(
        'mobile_inbound_seller_notification',
        'mobile_inbound.read',
        async (tx) => this.readPendingNotifications(tx, limit, null),
      );
    }
    return this.read((tx) =>
      this.readPendingNotifications(tx, limit, context.warehouseId),
    );
  }

  async markOutboxPublished(
    id: string,
    publishedAt: string,
  ): Promise<NotificationOutboxDoc> {
    const context = scopeStorage.getStore();
    if (!context) {
      return this.prisma.withSystemJobContext(
        'mobile_inbound_seller_notification',
        'mobile_inbound.update',
        async (tx) => this.publishOutbox(tx, id, publishedAt),
      );
    }
    return this.write((tx) => this.publishOutbox(tx, id, publishedAt));
  }

  private async readPendingNotifications(
    tx: Prisma.TransactionClient,
    limit: number,
    warehouseId: string | null,
  ): Promise<readonly NotificationOutboxDoc[]> {
    const rows = await tx.outboxEvent.findMany({
      where: {
        ...(warehouseId ? { warehouseId } : {}),
        status: OutboxStatus.PENDING,
        type: 'inbound.discrepancy.seller_notified',
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    return rows
      .map((row) => this.toOutbox(row))
      .filter((row): row is NotificationOutboxDoc => row !== null);
  }

  private async publishOutbox(
    tx: Prisma.TransactionClient,
    id: string,
    publishedAt: string,
  ): Promise<NotificationOutboxDoc> {
    const row = await tx.outboxEvent.update({
      where: { id },
      data: {
        status: OutboxStatus.PUBLISHED,
        publishedAt: new Date(publishedAt),
        updatedAt: new Date(publishedAt),
      },
    });
    const mapped = this.toOutbox(row);
    if (!mapped) {
      throw new MobileInboundDomainError(
        500,
        'INBOUND.PRISMA_MAPPING_FAILED',
        'Không thể đọc sự kiện thông báo vừa cập nhật.',
        { outboxEventId: id },
      );
    }
    return mapped;
  }

  private async read<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const context = scopeStorage.getStore();
    const tx = this.transaction ?? context?.tx;
    if (tx) return operation(tx);
    if (!context) throw scopeMissing();
    return this.withScopeTransaction(context, 'mobile_inbound.read', operation);
  }

  private async write<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const context = scopeStorage.getStore();
    const tx = this.transaction ?? context?.tx;
    if (tx) return operation(tx);
    if (!context) throw scopeMissing();
    return this.withScopeTransaction(
      context,
      'mobile_inbound.update',
      operation,
    );
  }

  private withScopeTransaction<T>(
    scope: MobileInboundPrismaScope,
    action: 'mobile_inbound.read' | 'mobile_inbound.update',
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.withOrcaContext(
      {
        actorScope: 'PLATFORM',
        platformUserId: scope.actor.platformUserId,
        warehouseId: scope.warehouseId,
        action,
      },
      operation,
    );
  }

  private toShipment(row: ShipmentRow): InboundShipmentDoc {
    return {
      id: row.id,
      tenantId: row.tenantId,
      sellerName: row.orcaTenant.name,
      warehouseId: row.warehouseId,
      asnCode: row.asnCode,
      externalReference: row.externalReference,
      cartonLabelRefs: cartonRefs(row.cartonLabelRefs),
      cartonCount: row.cartonCount,
      status: shipmentStatusToDoc(row.status),
      expectedArrivalAt: iso(row.expectedArrivalAt),
      arrivedAt: iso(row.arrivedAt),
      version: row.version,
      createdAt: isoRequired(row.createdAt),
      updatedAt: isoRequired(row.updatedAt),
    };
  }

  private toLine(row: LineRow): InboundLineDoc {
    return {
      id: row.id,
      tenantId: row.tenantId,
      warehouseId: row.warehouseId,
      inboundShipmentId: row.inboundShipmentId,
      lineNo: row.lineNo,
      productId: row.productId,
      sku: row.orcaProduct.sku,
      productName: row.orcaProduct.name,
      declaredQty: row.declaredQty,
      declaredLotCode: row.declaredLotCode,
      declaredExpiryOn: iso(row.declaredExpiryOn),
      unitWeightG: row.orcaProduct.weightG,
      unitVolumeM3: volumeFromDimensions(row.orcaProduct),
    };
  }

  private toReceipt(row: {
    readonly id: string;
    readonly tenantId: string;
    readonly warehouseId: string;
    readonly inboundShipmentId: string;
    readonly receivedByPlatformUserId: string;
    readonly operationKey: string;
    readonly status: string;
    readonly receivingRound: number;
    readonly version: number;
    readonly startedAt: Date;
    readonly completedAt: Date | null;
    readonly createdAt: Date;
    readonly updatedAt: Date;
  }): InboundReceiptDoc {
    const status = row.status;
    if (
      status !== 'RECEIVING' &&
      status !== 'COUNTED' &&
      status !== 'AWAITING_SELLER_CONFIRMATION' &&
      status !== 'COMPLETED'
    ) {
      throw new MobileInboundDomainError(
        500,
        'INBOUND.PRISMA_MAPPING_FAILED',
        'Phiếu nhận hàng có trạng thái không hỗ trợ.',
        { receiptId: row.id, status },
      );
    }
    return {
      id: row.id,
      tenantId: row.tenantId,
      warehouseId: row.warehouseId,
      inboundShipmentId: row.inboundShipmentId,
      receivedByPlatformUserId: row.receivedByPlatformUserId,
      operationKey: row.operationKey,
      status,
      receivingRound: row.receivingRound,
      version: row.version,
      startedAt: isoRequired(row.startedAt),
      completedAt: iso(row.completedAt),
      createdAt: isoRequired(row.createdAt),
      updatedAt: isoRequired(row.updatedAt),
    };
  }

  private toEvidence(row: {
    readonly id: string;
    readonly tenantId: string;
    readonly warehouseId: string;
    readonly receiptId: string | null;
    readonly receivingRecordId: string | null;
    readonly uploadedByPlatformUserId: string;
    readonly operationKey: string;
    readonly objectKey: string;
    readonly contentType: string;
    readonly fileSizeBytes: number;
    readonly sha256: string;
    readonly note: string;
    readonly receivingRound: number;
    readonly createdAt: Date;
    readonly verifiedAt: Date | null;
    readonly deletedAt: Date | null;
  }): ReceiptEvidenceDoc {
    const contentType = row.contentType;
    if (
      contentType !== 'video/mp4' &&
      contentType !== 'video/webm' &&
      contentType !== 'image/jpeg' &&
      contentType !== 'image/png' &&
      contentType !== 'image/webp'
    ) {
      throw new MobileInboundDomainError(
        500,
        'INBOUND.PRISMA_MAPPING_FAILED',
        'Video bằng chứng có content type không hỗ trợ.',
        { evidenceId: row.id },
      );
    }
    return {
      id: row.id,
      tenantId: row.tenantId,
      warehouseId: row.warehouseId,
      receiptId: row.receiptId ?? '',
      receivingRecordId: row.receivingRecordId,
      uploadedByPlatformUserId: row.uploadedByPlatformUserId,
      operationKey: row.operationKey,
      objectKey: row.objectKey,
      contentType,
      fileSizeBytes: row.fileSizeBytes,
      sha256: row.sha256,
      note: row.note,
      receivingRound: row.receivingRound,
      createdAt: isoRequired(row.createdAt),
      verifiedAt: iso(row.verifiedAt),
      deletedAt: iso(row.deletedAt),
    };
  }

  private toCount(row: CountRow): ReceiptCountDoc {
    const declared = row.inboundLine.declaredQty;
    return {
      id: row.id,
      tenantId: row.tenantId,
      warehouseId: row.warehouseId,
      receiptId: row.receiptId,
      inboundLineId: row.inboundLineId,
      declaredQtySnapshot: declared,
      receivedQty: row.receivedQty,
      varianceQty: row.receivedQty - declared,
      operationKey: row.requestOperationKey ?? row.operationKey,
      payloadHash: row.payloadHash,
      countedByPlatformUserId: row.countedByPlatformUserId,
      countedAt: isoRequired(row.countedAt),
      receiptVersion: row.receiptVersion,
      receivingRound: row.receivingRound,
    };
  }

  private toRecord(row: RecordRow): ReceivingRecordDoc {
    return {
      id: row.id,
      tenantId: row.tenantId,
      warehouseId: row.warehouseId,
      receiptId: row.receiptId ?? '',
      countId: row.countId ?? '',
      inboundLineId: row.inboundLineId,
      lotId: row.lotId,
      lotCode: row.orcaLot.lotCode,
      receivedQty: row.receivedQty,
      acceptedQty: row.acceptedQty,
      quarantinedQty: row.quarantinedQty,
      rejectedQty: row.rejectedQty,
      qcState: qcStateToDoc(row.qcState),
      receivedByPlatformUserId: row.receivedByPlatformUserId,
      receivedAt: isoRequired(row.receivedAt),
      operationKey: row.requestOperationKey ?? row.operationKey,
      evidenceKey: row.evidenceKey,
    };
  }

  private toDiscrepancy(row: DiscrepancyRow): InboundDiscrepancyDoc {
    const declaredQty = row.inboundLine?.declaredQty ?? row.qty;
    const actualReceivedQty = row.line?.receivedQty ?? row.qty;
    return {
      id: row.id,
      tenantId: row.tenantId,
      warehouseId: row.warehouseId,
      receiptId: row.receiptId,
      inboundLineId: row.inboundLineId ?? '',
      receivingRecordId: row.receivingRecordId,
      discrepancyType: discrepancyTypeToDoc(row.discrepancyType),
      declaredQty,
      actualReceivedQty,
      qty: row.qty,
      reason: row.reason,
      status: discrepancyStatusToDoc(row.status),
      videoEvidenceId: row.line?.evidenceKey ?? '',
      reportedByPlatformUserId: row.reportedByPlatformUserId ?? '',
      sellerNotifiedAt: null,
      sellerAcknowledgedAt: iso(row.sellerAcknowledgedAt),
      operationKey: row.operationKey,
      version: row.version,
      createdAt: isoRequired(row.createdAt),
      updatedAt: isoRequired(row.updatedAt),
    };
  }

  private toTask(
    row: TaskRow,
    resultingStockState: PutawayTaskDoc['resultingStockState'],
  ): PutawayTaskDoc {
    return {
      id: row.id,
      tenantId: row.tenantId,
      warehouseId: row.warehouseId,
      receivingRecordId: row.receivingRecordId ?? '',
      lotId: row.lotId,
      fromBinId: row.fromBinId,
      toBinId: row.toBinId,
      toBinCode: row.orcaToBin.code,
      qty: row.qty,
      confirmedQty: row.confirmedQty,
      status: taskStatusToDoc(row.status),
      resultingStockState,
      putawayByPlatformUserId: row.assignedToPlatformUserId ?? '',
      putawayAt: isoRequired(row.createdAt),
      operationKey: row.requestOperationKey ?? row.operationKey,
      version: row.version,
    };
  }

  private async toBin(
    tx: Prisma.TransactionClient,
    row: BinRow,
  ): Promise<BinLocationDoc> {
    const stocks = await tx.inventoryStock.findMany({
      where: { warehouseId: row.warehouseId, binId: row.id },
      select: {
        onHandQty: true,
        unitWeightG: true,
        unitVolumeM3: true,
      },
    });
    let usedWeightG = 0;
    let usedVolumeMicros = 0;
    for (const stock of stocks) {
      const weight = stock.unitWeightG ?? 0;
      const volumeMicros = stock.unitVolumeM3
        ? Math.round(Number(stock.unitVolumeM3) * 1_000_000)
        : 0;
      usedWeightG += stock.onHandQty * weight;
      usedVolumeMicros += stock.onHandQty * volumeMicros;
    }
    const maxWeightG = Number(row.maxWeightG);
    const maxVolumeMicros = Math.round(Number(row.maxVolumeM3) * 1_000_000);
    return {
      id: row.id,
      warehouseId: row.warehouseId,
      zoneId: row.zoneId,
      zoneCode: row.orcaZone.code,
      zoneType: zoneTypeToDoc(row.orcaZone.zoneType),
      code: row.code,
      barcode: row.barcode,
      isActive: row.isActive,
      maxWeightG,
      maxVolumeM3: (maxVolumeMicros / 1_000_000).toFixed(6),
      availableWeightG: Math.max(0, maxWeightG - usedWeightG),
      availableVolumeM3: (
        Math.max(0, maxVolumeMicros - usedVolumeMicros) / 1_000_000
      ).toFixed(6),
    };
  }

  private toStock(row: {
    readonly id: string;
    readonly tenantId: string;
    readonly warehouseId: string;
    readonly binId: string | null;
    readonly lotId: string | null;
    readonly stockState: StockState;
    readonly onHandQty: number;
    readonly reservedQty: number;
    readonly version: number;
    readonly updatedAt: Date;
  }): InventoryStockDoc {
    return {
      id: row.id,
      tenantId: row.tenantId,
      warehouseId: row.warehouseId,
      binId: row.binId ?? '',
      lotId: row.lotId ?? '',
      stockState: stockStateToDoc(row.stockState),
      onHandQty: row.onHandQty,
      reservedQty: row.reservedQty,
      version: row.version,
      updatedAt: isoRequired(row.updatedAt),
    };
  }

  private toOutbox(row: {
    readonly id: string;
    readonly tenantId: string | null;
    readonly warehouseId: string | null;
    readonly aggregateId: string;
    readonly type: string;
    readonly payload: Prisma.JsonValue;
    readonly createdAt: Date;
    readonly publishedAt: Date | null;
  }): NotificationOutboxDoc | null {
    const eventType = outboxEventTypeToDoc(row.type);
    if (!eventType) return null;
    return {
      id: row.id,
      tenantId: row.tenantId ?? '',
      warehouseId: row.warehouseId ?? '',
      eventType,
      aggregateId: row.aggregateId,
      payloadJson: JSON.stringify(row.payload),
      operationKey: row.id,
      createdAt: isoRequired(row.createdAt),
      publishedAt: iso(row.publishedAt),
    };
  }
}
