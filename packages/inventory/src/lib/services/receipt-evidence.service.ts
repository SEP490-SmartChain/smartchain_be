import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type ReceiptEvidence } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  ApplicationError,
  EvidenceStorage,
  UploadRateLimiter,
  type EvidenceObject,
} from '@orca/shared';

import { InventoryClock } from '../adapters/inventory-clock';
import {
  evidenceError,
  validateReceiptEvidence,
  type ReceiptEvidenceInput,
} from '../domain/receipt-evidence';

/** UC-39 private photos. This service does not approve QC or post stock. */
@Injectable()
export class ReceiptEvidenceService {
  constructor(
    private readonly db: PrismaService,
    private readonly storage: EvidenceStorage,
    private readonly limiter: UploadRateLimiter,
    private readonly clock: InventoryClock,
  ) {}

  async list(asnId: string, recordId: string | null, context: OrcaRlsContext) {
    this.scope(context, 'asn_evidence.read');
    return this.db.withOrcaContext(context, async (tx) => {
      const record = await this.record(tx, asnId, recordId, context);
      const rows = await tx.receiptEvidence.findMany({
        where: {
          receivingRecordId: recordId,
          ...(recordId === null ? { receiptId: record.receiptId } : {}),
          warehouseId: context.warehouseId,
          deletedAt: null,
          receivingRound: record.receivingRound,
        },
        orderBy: { createdAt: 'asc' },
      });
      return {
        items: rows
          .filter(
            (row) =>
              row.verifiedAt !== null ||
              row.uploadedByPlatformUserId === this.actor(context),
          )
          .map((row) => ({
            ...this.project(row),
            canDelete:
              recordId === null &&
              row.uploadedByPlatformUserId === this.actor(context),
          })),
      };
    });
  }

  async presign(
    asnId: string,
    recordId: string | null,
    input: ReceiptEvidenceInput,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'asn_evidence.create');
    validateReceiptEvidence(input);
    if (recordId !== null && input.contentType.startsWith('video/'))
      throw evidenceError('INVALID');
    // Derive the seller from visible physical evidence before consuming its quota.
    const tenantId = await this.db.withOrcaContext(
      context,
      async (tx) => (await this.record(tx, asnId, recordId, context)).tenantId,
    );
    const limit = await this.limiter.consume(tenantId, this.actor(context));
    if (!limit.isAllowed)
      throw new ApplicationError({
        category: 'RATE_LIMIT',
        code: 'UPLOAD.PRESIGN_RATE_LIMITED',
        message: 'Too many photo upload requests.',
        messageKey: 'upload.presignRateLimited',
        details: { retryAfter: limit.retryAfterSeconds },
      });
    const row = await this.write(context, async (tx) => {
      const record = await this.record(tx, asnId, recordId, context, true);
      if (recordId === null && input.expectedRound !== record.receivingRound)
        throw evidenceError('CONFLICT');
      const prior = await tx.receiptEvidence.findFirst({
        where: { tenantId: record.tenantId, operationKey: input.operationKey },
      });
      if (prior) {
        if (prior.deletedAt || prior.receivingRound !== record.receivingRound)
          throw evidenceError('CONFLICT');
        if (
          prior.receivingRecordId !== recordId ||
          (recordId === null && prior.receiptId !== record.receiptId) ||
          prior.uploadedByPlatformUserId !== this.actor(context) ||
          prior.sha256 !== input.sha256 ||
          prior.note !== (input.note?.trim() ?? '') ||
          prior.contentType !== input.contentType ||
          prior.fileSizeBytes !== input.fileSizeBytes
        )
          throw evidenceError('CONFLICT');
        if (!prior.verifiedAt) this.open(record);
        return prior;
      }
      this.open(record);
      if (
        (await tx.receiptEvidence.count({
          where: {
            receivingRecordId: recordId,
            ...(recordId === null ? { receiptId: record.receiptId } : {}),
            deletedAt: null,
            receivingRound: record.receivingRound,
          },
        })) >= 10
      )
        throw evidenceError('LIMIT');
      const id = randomUUID(),
        extension = {
          'image/png': 'png',
          'image/jpeg': 'jpg',
          'image/webp': 'webp',
          'video/mp4': 'mp4',
          'video/webm': 'webm',
        }[input.contentType];
      return tx.receiptEvidence.create({
        data: {
          id,
          tenantId: record.tenantId,
          warehouseId: record.warehouseId,
          receivingRecordId: recordId,
          receiptId: recordId === null ? record.receiptId : null,
          uploadedByPlatformUserId: this.actor(context),
          operationKey: input.operationKey,
          objectKey: `tenants/${record.tenantId}/warehouses/${record.warehouseId}/receipts/${record.receiptId}${recordId === null ? '' : `/records/${recordId}`}/evidence/${id}.${extension}`,
          contentType: input.contentType,
          fileSizeBytes: input.fileSizeBytes,
          sha256: input.sha256,
          note: input.note?.trim() ?? '',
          receivingRound: record.receivingRound,
          createdAt: this.clock.now(),
        },
      });
    });
    if (row.verifiedAt) return { evidence: this.project(row), upload: null };
    return {
      evidence: this.project(row),
      upload: await this.storage.signUpload(this.object(row)),
    };
  }

  async confirm(
    asnId: string,
    recordId: string | null,
    evidenceId: string,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'asn_evidence.update');
    const row = await this.db.withOrcaContext(context, async (tx) => {
      await this.record(tx, asnId, recordId, context);
      return this.photo(tx, recordId, evidenceId, context, true, asnId);
    });
    if (row.verifiedAt) return this.project(row);
    // No network calls inside SQL transactions. Recheck live scope and state after storage I/O.
    await this.storage.verify(this.object(row));
    return this.write(context, async (tx) => {
      const record = await this.record(tx, asnId, recordId, context, true);
      const current = await this.photo(
        tx,
        recordId,
        evidenceId,
        context,
        true,
        asnId,
      );
      if (current.verifiedAt) return this.project(current);
      this.open(record);
      return this.project(
        await tx.receiptEvidence.update({
          where: { id: current.id },
          data: { verifiedAt: this.clock.now() },
        }),
      );
    });
  }

  async download(
    asnId: string,
    recordId: string | null,
    evidenceId: string,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'asn_evidence.read');
    const row = await this.db.withOrcaContext(context, async (tx) => {
      await this.record(tx, asnId, recordId, context);
      return this.photo(tx, recordId, evidenceId, context, false, asnId);
    });
    if (!row.verifiedAt) throw evidenceError('UNVERIFIED');
    return { id: row.id, ...(await this.storage.signDownload(row.objectKey)) };
  }

  async delete(
    asnId: string,
    recordId: string | null,
    evidenceId: string,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'asn_evidence.update');
    if (recordId !== null) throw evidenceError('FORBIDDEN');
    const row = await this.write(context, async (tx) => {
      const record = await this.record(tx, asnId, null, context, true);
      const current = await this.photo(
        tx,
        null,
        evidenceId,
        context,
        true,
        asnId,
        true,
      );
      if (
        current.receivingRecordId !== null ||
        current.receiptId !== record.receiptId
      )
        throw evidenceError('NOT_FOUND');
      if (current.deletedAt) return current;
      if (current.receivingRound !== record.receivingRound)
        throw evidenceError('CONFLICT');
      this.open(record);
      return tx.receiptEvidence.update({
        where: { id: current.id },
        data: { deletedAt: this.clock.now() },
      });
    });
    if (!row.deletedAt) throw evidenceError('CONFLICT');
    if (!this.storage.deleteObject) {
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'UPLOAD.STORAGE_UNAVAILABLE',
        message: 'Evidence storage does not support object cleanup.',
        messageKey: 'upload.storageUnavailable',
        retryable: true,
      });
    }
    // The database tombstone commits first. Repeating this call is safe if storage cleanup failed.
    await this.storage.deleteObject(row.objectKey);
    return { id: row.id, deletedAt: row.deletedAt };
  }

  private async record(
    tx: Prisma.TransactionClient,
    asnId: string,
    recordId: string | null,
    context: OrcaRlsContext,
    lock = false,
  ) {
    if (lock) {
      await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
      await tx.$queryRaw`SELECT id FROM inbound_shipments WHERE id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM inbound_receipts WHERE inbound_shipment_id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
    }
    if (recordId === null) {
      const receipt = await tx.inboundReceipt.findFirst({
        where: { inboundShipmentId: asnId, warehouseId: context.warehouseId },
        select: {
          id: true,
          tenantId: true,
          warehouseId: true,
          status: true,
          receivingRound: true,
          asn: { select: { status: true } },
        },
      });
      if (!receipt) throw evidenceError('NOT_FOUND');
      return {
        ...receipt,
        receiptId: receipt.id,
        qcState: 'PENDING',
        orcaReceipt: { status: receipt.status, asn: receipt.asn },
      };
    }
    const record = await tx.receivingRecord.findFirst({
      where: {
        id: recordId,
        warehouseId: context.warehouseId,
        countId: { not: null },
        orcaReceipt: { inboundShipmentId: asnId },
      },
      select: {
        id: true,
        tenantId: true,
        warehouseId: true,
        receiptId: true,
        qcState: true,
        orcaCount: { select: { receivingRound: true } },
        orcaReceipt: {
          select: {
            status: true,
            receivingRound: true,
            asn: { select: { status: true } },
          },
        },
      },
    });
    if (!record) throw evidenceError('NOT_FOUND');
    if (
      !record.orcaCount ||
      !record.orcaReceipt ||
      record.orcaCount.receivingRound !== record.orcaReceipt.receivingRound
    )
      throw evidenceError('CONFLICT');
    return { ...record, receivingRound: record.orcaCount.receivingRound };
  }
  private open(record: {
    qcState: string;
    orcaReceipt: { status: string; asn: { status: string } } | null;
  }) {
    if (
      record.qcState === 'APPROVED' ||
      record.orcaReceipt?.status !== 'RECEIVING' ||
      !['ARRIVED', 'RECEIVING', 'DISCREPANCY'].includes(
        record.orcaReceipt.asn.status,
      )
    )
      throw evidenceError('CONFLICT');
  }
  private async photo(
    tx: Prisma.TransactionClient,
    recordId: string | null,
    id: string,
    context: OrcaRlsContext,
    creatorOnly = false,
    asnId?: string,
    includeDeleted = false,
  ) {
    const row = await tx.receiptEvidence.findFirst({
      where: {
        id,
        receivingRecordId: recordId,
        warehouseId: context.warehouseId,
        ...(includeDeleted ? {} : { deletedAt: null }),
      },
    });
    if (!row) throw evidenceError('NOT_FOUND');
    if (recordId === null) {
      const receipt = await tx.inboundReceipt.findFirst({
        where: {
          id: row.receiptId ?? '',
          inboundShipmentId: asnId,
          warehouseId: context.warehouseId,
        },
      });
      if (!receipt) throw evidenceError('NOT_FOUND');
      if (!includeDeleted && row.receivingRound !== receipt.receivingRound)
        throw evidenceError('CONFLICT');
    }
    if (creatorOnly && row.uploadedByPlatformUserId !== this.actor(context))
      throw evidenceError('FORBIDDEN');
    return row;
  }
  private project(row: ReceiptEvidence) {
    return {
      id: row.id,
      receivingRecordId: row.receivingRecordId,
      ...(row.receivingRecordId === null
        ? { receiptId: row.receiptId, note: row.note }
        : {}),
      contentType: row.contentType,
      fileSizeBytes: row.fileSizeBytes,
      createdAt: row.createdAt,
      verifiedAt: row.verifiedAt,
    };
  }
  private object(row: ReceiptEvidence): EvidenceObject {
    const contentType = row.contentType;
    if (
      contentType !== 'image/png' &&
      contentType !== 'image/jpeg' &&
      contentType !== 'image/webp' &&
      contentType !== 'video/mp4' &&
      contentType !== 'video/webm'
    )
      throw evidenceError('INVALID');
    return {
      objectKey: row.objectKey,
      contentType,
      fileSizeBytes: row.fileSizeBytes,
      sha256: row.sha256,
    };
  }
  private actor(context: OrcaRlsContext) {
    if (context.actorScope !== 'PLATFORM') throw evidenceError('FORBIDDEN');
    return context.platformUserId;
  }
  private scope(context: OrcaRlsContext, action: string) {
    if (
      context.actorScope !== 'PLATFORM' ||
      !context.platformUserId ||
      !context.warehouseId ||
      context.tenantId !== undefined ||
      context.action !== action
    )
      throw evidenceError('FORBIDDEN');
  }
  private async write<T>(
    context: OrcaRlsContext,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.withOrcaContext(context, fn);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002', 'P2004', 'P2010', 'P2028', 'P2034'].includes(error.code)
      )
        throw evidenceError('CONFLICT');
      throw error;
    }
  }
}
