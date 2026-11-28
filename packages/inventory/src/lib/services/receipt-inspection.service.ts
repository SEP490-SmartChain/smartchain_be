import { readAsnReceiptPolicy } from '../domain/asn-receipt-policy';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type ReceiptInspection } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { InventoryClock } from '../adapters/inventory-clock';
import { countLotDates } from '../domain/receipt-count';
import {
  inspectionError,
  inspectionPayload,
  validateInspectionDisposition,
  type ReceiptInspectionInput,
} from '../domain/receipt-inspection';

function project(row: ReceiptInspection) {
  return {
    id: row.id,
    receivingRecordId: row.receivingRecordId,
    inspectionVersion: row.inspectionVersion,
    receiptVersion: row.receiptVersion,
    acceptedQty: row.acceptedQty,
    quarantinedQty: row.quarantinedQty,
    rejectedQty: row.rejectedQty,
    reasonCode: row.reasonCode,
    reason: row.reason,
    photoIds: row.photoIds,
    inspectedAt: row.inspectedAt,
    status: row.status,
  };
}
/** UC-39 proposes actual QC. Approval and physical inventory remain separate workflows. */
@Injectable()
export class ReceiptInspectionService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
  ) {}
  async get(asnId: string, recordId: string, context: OrcaRlsContext) {
    this.scope(context, 'asn_qc.read');
    return this.db.withOrcaContext(context, async (tx) => {
      const record = await this.record(tx, asnId, recordId, context);
      const items = await tx.receiptInspection.findMany({
        where: { receivingRecordId: record.id },
        orderBy: { inspectionVersion: 'asc' },
      });
      const lastInspection = items.at(-1);
      const review = lastInspection
        ? await tx.receiptReview.findFirst({
            where: {
              receiptId: record.orcaReceipt.id,
              inspectionIds: { has: lastInspection.id },
            },
            orderBy: { receiptVersion: 'desc' },
            select: { decision: true },
          })
        : null;
      return {
        receivingRecordId: record.id,
        receivedQty: record.receivedQty,
        receiptVersion: record.orcaReceipt.version,
        qcState: record.qcState,
        lastDecision: review?.decision ?? null,
        items: items.map(project),
      };
    });
  }
  async propose(
    asnId: string,
    recordId: string,
    input: ReceiptInspectionInput,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'asn_qc.create');
    const normalized = inspectionPayload(asnId, recordId, input);
    const actorId =
      context.actorScope === 'PLATFORM' ? context.platformUserId : '';
    try {
      return await this.db.withOrcaContext(context, async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
        // Same lock order as arrival/count/photos: ASN, receipt, then counted record.
        await tx.$queryRaw`SELECT id FROM inbound_shipments WHERE id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM inbound_receipts WHERE inbound_shipment_id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM receiving_records WHERE id=${recordId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
        const record = await this.record(tx, asnId, recordId, context);
        if (
          record.orcaCount?.receivingRound !== record.orcaReceipt.receivingRound
        )
          throw inspectionError(
            'CONFLICT',
            'This inspection belongs to a previous receiving round. Recount the goods first.',
          );
        const prior = await tx.receiptInspection.findFirst({
          where: {
            tenantId: record.tenantId,
            operationKey: input.operationKey,
          },
        });
        if (prior) {
          if (
            prior.receivingRecordId !== normalized.recordId ||
            prior.inspectedByPlatformUserId !== actorId ||
            prior.payloadHash !== normalized.hash
          )
            throw inspectionError(
              'CONFLICT',
              'This operation was already used for different QC evidence.',
            );
          return project(prior);
        }
        if (
          record.qcState !== 'PENDING' ||
          record.orcaReceipt.status !== 'RECEIVING' ||
          !['ARRIVED', 'RECEIVING'].includes(record.orcaReceipt.asn.status) ||
          record.orcaReceipt.version !== input.expectedVersion
        )
          throw inspectionError(
            'CONFLICT',
            'Reload the open receipt; an inspection is already pending or this revision changed.',
          );
        const [calendar] = await tx.$queryRaw<
          { localDate: string }[]
        >`SELECT (${record.receivedAt}::timestamptz AT TIME ZONE time_zone)::date::text AS "localDate" FROM warehouses WHERE id=${record.warehouseId}::uuid`;
        if (!calendar)
          throw inspectionError(
            'NOT_FOUND',
            'Warehouse calendar is unavailable.',
          );
        const localDate = calendar.localDate;
        const product = await readAsnReceiptPolicy(
          tx,
          asnId,
          record.orcaLot.productId,
        );
        const dates = countLotDates(
          {
            lotCode: record.orcaLot.lotCode,
            receivedQty: record.receivedQty,
            manufacturedOn: record.orcaLot.manufacturedOn
              ?.toISOString()
              .slice(0, 10),
            expiresOn: record.orcaLot.expiresOn?.toISOString().slice(0, 10),
          },
          {
            manufactureRequired: product.manufactureRequired,
            trackExpiry: product.trackExpiry,
            shelfLifeDays: product.shelfLifeDays,
            minimumPct: Number(product.minInboundShelfLifePct),
          },
          localDate,
        );
        validateInspectionDisposition(
          record.receivedQty,
          input,
          dates.requiresQuarantine ||
            !['SELLABLE', 'NEAR_EXPIRY'].includes(record.orcaLot.status),
        );
        const photos = await tx.receiptEvidence.findMany({
          where: {
            id: { in: normalized.photoIds },
            receivingRecordId: record.id,
            tenantId: record.tenantId,
            warehouseId: record.warehouseId,
            verifiedAt: { not: null },
          },
        });
        if (photos.length !== normalized.photoIds.length)
          throw inspectionError(
            'INVALID',
            'Select confirmed photos belonging to this physical lot.',
          );
        const last = await tx.receiptInspection.aggregate({
          where: { receivingRecordId: recordId },
          _max: { inspectionVersion: true },
        });
        const now = this.clock.now();
        if (!Number.isFinite(now.getTime()) || now < record.receivedAt)
          throw inspectionError(
            'CONFLICT',
            'Inspection time must follow physical receiving.',
          );
        const inspection = await tx.receiptInspection.create({
          data: {
            id: randomUUID(),
            tenantId: record.tenantId,
            warehouseId: record.warehouseId,
            receivingRecordId: record.id,
            operationKey: input.operationKey,
            payloadHash: normalized.hash,
            inspectionVersion: (last._max.inspectionVersion ?? 0) + 1,
            receiptVersion: record.orcaReceipt.version + 1,
            acceptedQty: input.acceptedQty,
            quarantinedQty: input.quarantinedQty,
            rejectedQty: input.rejectedQty,
            reasonCode: input.reasonCode,
            reason: normalized.reason,
            photoIds: normalized.photoIds,
            inspectedByPlatformUserId: actorId,
            inspectedAt: now,
            status: 'PROPOSED',
          },
        });
        const evidenceKey =
          photos.find((photo) => photo.id === normalized.photoIds[0])
            ?.objectKey ?? null;
        const findings = [
          ['ACCEPTED', input.acceptedQty],
          ['QUARANTINED', input.quarantinedQty],
          ['REJECTED', input.rejectedQty],
        ] as const;
        await tx.qCResult.createMany({
          data: findings
            .filter(([, qty]) => qty > 0)
            .map(([conditionCode, qty]) => ({
              id: randomUUID(),
              tenantId: record.tenantId,
              warehouseId: record.warehouseId,
              receivingRecordId: record.id,
              receiptInspectionId: inspection.id,
              inspectionVersion: inspection.inspectionVersion,
              conditionCode,
              qty,
              reason: normalized.reason,
              evidenceKey,
              inspectedByPlatformUserId: actorId,
              status: 'PROPOSED',
            })),
        });
        await tx.receivingRecord.update({
          where: { id: recordId },
          data: { qcState: 'REVIEW_REQUIRED' },
        });
        await tx.inboundReceipt.update({
          where: { id: record.orcaReceipt.id },
          data: { version: { increment: 1 } },
        });
        return project(inspection);
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002', 'P2004', 'P2010', 'P2028', 'P2034'].includes(error.code)
      )
        throw inspectionError(
          'CONFLICT',
          'The receipt or its evidence changed. Reload or retry the same inspection.',
        );
      throw error;
    }
  }
  private async record(
    tx: Prisma.TransactionClient,
    asnId: string,
    recordId: string,
    context: OrcaRlsContext,
  ) {
    const record = await tx.receivingRecord.findFirst({
      where: {
        id: recordId,
        warehouseId: context.warehouseId,
        countId: { not: null },
        orcaReceipt: { inboundShipmentId: asnId },
      },
      include: {
        orcaReceipt: true,
        orcaCount: { select: { receivingRound: true } },
        orcaLot: { include: { orcaProduct: true } },
      },
    });
    if (!record || !record.orcaReceipt)
      throw inspectionError(
        'NOT_FOUND',
        'Counted lot was not found in this arrived receipt.',
      );
    const asn = await tx.inboundShipment.findFirst({
      where: {
        id: asnId,
        tenantId: record.tenantId,
        warehouseId: context.warehouseId,
      },
      select: { status: true },
    });
    if (!asn) throw inspectionError('NOT_FOUND', 'Receipt ASN is unavailable.');
    return { ...record, orcaReceipt: { ...record.orcaReceipt, asn } };
  }
  private scope(
    context: OrcaRlsContext,
    action: 'asn_qc.read' | 'asn_qc.create',
  ) {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.tenantId !== undefined ||
      !context.warehouseId ||
      context.action !== action
    )
      throw inspectionError(
        'FORBIDDEN',
        'Assigned warehouse QC access is required.',
      );
  }
}
