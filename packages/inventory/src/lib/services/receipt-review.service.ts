import {
  readAsnReceiptPolicy,
  type AsnReceiptPolicy,
} from '../domain/asn-receipt-policy';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma, type ReceiptReview } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  ASN_RECEIVED_TOPIC,
  RealtimeEventBusPort,
  isAsnReceivedEventV1,
  type AsnReceivedEventV1,
} from '@orca/shared';
import { InventoryClock } from '../adapters/inventory-clock';
import { countLotDates } from '../domain/receipt-count';
import {
  reviewError,
  reviewPayload,
  type ReceiptReviewInput,
} from '../domain/receipt-review';

const include = {
  asn: {
    include: {
      orcaInboundLineInboundShipmentId: { orderBy: { lineNo: 'asc' as const } },
    },
  },
  counts: {
    include: {
      records: {
        orderBy: { id: 'asc' as const },
        include: {
          orcaLot: { include: { orcaProduct: true } },
          inspections: {
            orderBy: { inspectionVersion: 'desc' as const },
            take: 1,
          },
        },
      },
    },
  },
  discrepancies: {
    where: { sourceRef: { not: null } },
    orderBy: { id: 'asc' as const },
  },
  reviews: { orderBy: { receiptVersion: 'asc' as const } },
} satisfies Prisma.InboundReceiptInclude;
type Receipt = Prisma.InboundReceiptGetPayload<{ include: typeof include }>;
type ReviewBlocker = {
  code:
    | 'RECEIPT_NOT_OPEN'
    | 'EVIDENCE_REQUIRED'
    | 'COUNT_REQUIRED'
    | 'INSPECTION_REQUIRED'
    | 'DISCREPANCY_REPORT_REQUIRED';
  inboundLineId: string | null;
  receivingRecordId: string | null;
};
function project(row: ReceiptReview) {
  return {
    id: row.id,
    receiptId: row.receiptId,
    decision: row.decision,
    reason: row.reason,
    inspectionIds: row.inspectionIds,
    discrepancyIds: row.discrepancyIds,
    receiptVersion: row.receiptVersion,
    receivingRound: row.receivingRound,
    reviewedAt: row.reviewedAt,
    notificationState: 'PENDING' as const,
  };
}
function readiness(receipt: Receipt, hasEvidence: boolean) {
  const blockers: ReviewBlocker[] = [];
  if (!hasEvidence)
    blockers.push({
      code: 'EVIDENCE_REQUIRED',
      inboundLineId: null,
      receivingRecordId: null,
    });
  if (
    receipt.status !== 'RECEIVING' ||
    !['RECEIVING', 'DISCREPANCY'].includes(receipt.asn.status)
  )
    blockers.push({
      code: 'RECEIPT_NOT_OPEN',
      inboundLineId: null,
      receivingRecordId: null,
    });
  for (const line of receipt.asn.orcaInboundLineInboundShipmentId) {
    const count = receipt.counts.find((c) => c.inboundLineId === line.id);
    if (!count)
      blockers.push({
        code: 'COUNT_REQUIRED',
        inboundLineId: line.id,
        receivingRecordId: null,
      });
    for (const record of count?.records ?? []) {
      if (
        record.qcState !== 'REVIEW_REQUIRED' ||
        record.inspections[0]?.status !== 'PROPOSED'
      )
        blockers.push({
          code: 'INSPECTION_REQUIRED',
          inboundLineId: line.id,
          receivingRecordId: record.id,
        });
    }
  }
  const ready =
    receipt.status === 'RECEIVING' &&
    ['RECEIVING', 'DISCREPANCY'].includes(receipt.asn.status) &&
    receipt.asn.orcaInboundLineInboundShipmentId.length > 0 &&
    receipt.counts.length ===
      receipt.asn.orcaInboundLineInboundShipmentId.length &&
    receipt.counts.every((c) =>
      c.records.every(
        (r) =>
          r.qcState === 'REVIEW_REQUIRED' &&
          r.inspections[0]?.status === 'PROPOSED',
      ),
    );
  const sources = new Set(receipt.discrepancies.map((d) => d.sourceRef));
  const missing = receipt.counts
    .flatMap((c) => {
      const line = receipt.asn.orcaInboundLineInboundShipmentId.find(
        (l) => l.id === c.inboundLineId,
      );
      const quantity =
        line &&
        c.receivedQty !== line.declaredQty &&
        !sources.has(
          `count:${c.id}:${c.receivedQty < line.declaredQty ? 'SHORT' : 'OVER'}`,
        )
          ? 1
          : 0;
      if (quantity)
        blockers.push({
          code: 'DISCREPANCY_REPORT_REQUIRED',
          inboundLineId: c.inboundLineId,
          receivingRecordId: null,
        });
      return [
        quantity,
        ...c.records.map((r) => {
          const q = r.inspections[0];
          const missing =
            q &&
            q.quarantinedQty + q.rejectedQty > 0 &&
            !sources.has(`inspection:${q.id}:${q.reasonCode}`)
              ? 1
              : 0;
          if (missing)
            blockers.push({
              code: 'DISCREPANCY_REPORT_REQUIRED',
              inboundLineId: c.inboundLineId,
              receivingRecordId: r.id,
            });
          return missing;
        }),
      ];
    })
    .reduce((sum, n) => sum + n, 0);
  return {
    ready,
    canApprove: ready && missing === 0 && hasEvidence,
    unreportedDiscrepancies: missing,
    blockers,
  };
}
@Injectable()
export class ReceiptReviewService {
  private readonly logger = new Logger(ReceiptReviewService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  private async hasEvidence(
    tx: Prisma.TransactionClient,
    receiptId: string,
    receivingRound: number,
    videoOnly = false,
  ): Promise<boolean> {
    return (
      (await tx.receiptEvidence.count({
        where: {
          verifiedAt: { not: null },
          deletedAt: null,
          receivingRound,
          ...(videoOnly
            ? { contentType: { in: ['video/mp4', 'video/webm'] } }
            : {}),
          OR: [{ receiptId }, { record: { receiptId } }],
        },
      })) > 0
    );
  }
  async get(asnId: string, context: OrcaRlsContext) {
    this.scope(context, 'asn_review.read');
    return this.db.withOrcaContext(context, async (tx) => {
      const receipt = await this.receipt(tx, asnId, context);
      return {
        receiptId: receipt.id,
        receiptVersion: receipt.version,
        receivingRound: receipt.receivingRound,
        asnId,
        asnStatus: receipt.asn.status,
        status: receipt.status,
        hasVerifiedVideo: await this.hasEvidence(
          tx,
          receipt.id,
          receipt.receivingRound,
          true,
        ),
        ...readiness(
          receipt,
          await this.hasEvidence(tx, receipt.id, receipt.receivingRound),
        ),
        inspectionIds: receipt.counts
          .flatMap((c) =>
            c.records.flatMap((r) => r.inspections.map((q) => q.id)),
          )
          .sort(),
        discrepancyIds: receipt.discrepancies.map((d) => d.id).sort(),
        records: receipt.counts.flatMap((c) =>
          c.records.map((r) => ({
            receivingRecordId: r.id,
            lotCode: r.orcaLot.lotCode,
            receivedQty: r.receivedQty,
            qcState: r.qcState,
            inspection: r.inspections[0]
              ? {
                  id: r.inspections[0].id,
                  acceptedQty: r.inspections[0].acceptedQty,
                  quarantinedQty: r.inspections[0].quarantinedQty,
                  rejectedQty: r.inspections[0].rejectedQty,
                  reasonCode: r.inspections[0].reasonCode,
                  reason: r.inspections[0].reason,
                  photoIds: r.inspections[0].photoIds,
                }
              : null,
          })),
        ),
        items: receipt.reviews.map(project),
      };
    });
  }
  async listPolicyAdjustments(asnId: string, context: OrcaRlsContext) {
    this.scope(context, 'asn_review.read');
    return this.db.withOrcaContext(context, async (tx) => {
      const notice = await tx.inboundShipment.findFirst({
        where: { id: asnId, warehouseId: context.warehouseId },
        select: { id: true },
      });
      if (!notice)
        throw reviewError('NOT_FOUND', 'The ASN is outside this warehouse.');
      return tx.asnPolicyAdjustment.findMany({
        where: { asnId, warehouseId: context.warehouseId },
        select: {
          id: true,
          productId: true,
          status: true,
          reason: true,
          nextRound: true,
          oldPolicy: true,
          newPolicy: true,
          lotDetails: true,
          relabelProof: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
      });
    });
  }

  async adjustPolicy(
    asnId: string,
    input: {
      operationKey: string;
      expectedVersion: number;
      productId: string;
      reason: string;
      policy: Omit<AsnReceiptPolicy, 'source'>;
      correction?: {
        lotId: string;
        lotCode: string;
        manufacturedOn: string | null;
        expiresOn: string | null;
        evidenceId: string;
      };
    },
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'asn_review.create');
    try {
      return await this.db.withOrcaContext(context, async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
        const [row] = await tx.$queryRaw<{ status: string }[]>`
          SELECT public.orca_create_asn_policy_adjustment(
            ${asnId}::uuid,${context.warehouseId}::uuid,${input.productId}::uuid,
            ${input.operationKey}::uuid,${input.expectedVersion}::integer,${input.reason},
            ${JSON.stringify(input.policy)}::jsonb,
            ${input.correction ? JSON.stringify(input.correction) : null}::jsonb
          ) AS status
        `;
        if (!row) throw reviewError('CONFLICT', 'No adjustment was recorded.');
        return { id: input.operationKey, status: row.status };
      });
    } catch (error) {
      throw this.adjustmentError(error);
    }
  }

  async verifyPolicyRelabel(
    asnId: string,
    adjustmentId: string,
    lotCode: string,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'asn_review.create');
    try {
      return await this.db.withOrcaContext(context, async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
        await tx.$executeRaw`SELECT public.orca_verify_asn_adjustment_relabel(${asnId}::uuid,
          ${context.warehouseId}::uuid,${adjustmentId}::uuid,${lotCode})`;
        return { id: adjustmentId, status: 'RELABEL_VERIFIED' as const };
      });
    } catch (error) {
      throw this.adjustmentError(error);
    }
  }

  private adjustmentError(error: unknown): unknown {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2010'
    ) {
      switch (error.meta?.['code']) {
        case '42501':
          return reviewError(
            'FORBIDDEN',
            'Warehouse Manager access is required.',
          );
        case 'P0002':
          return reviewError(
            'NOT_FOUND',
            'The assignment, SKU or lot is outside this receipt.',
          );
        case '22007':
        case '22008':
        case '22023':
          return reviewError(
            'INVALID',
            'The corrected configuration or lot details are invalid.',
          );
        case '23505':
        case '23514':
        case '55P03':
        case '40P01':
          return reviewError(
            'CONFLICT',
            'Reload the receipt. Its status, stock, evidence or lot no longer permits this adjustment.',
          );
      }
    }
    return error;
  }

  async decide(
    asnId: string,
    input: ReceiptReviewInput,
    context: OrcaRlsContext,
  ) {
    return this.recordDecision(asnId, input, context, false);
  }

  async finalize(
    asnId: string,
    input: ReceiptReviewInput,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'asn_review.update');
    if (input.decision !== 'APPROVE')
      throw reviewError(
        'INVALID',
        'Staff can only finalize the current receipt.',
      );
    // Use the existing disposition transaction and its database invariants.
    return this.recordDecision(
      asnId,
      input,
      { ...context, action: 'asn_review.create' },
      true,
    );
  }

  private async recordDecision(
    asnId: string,
    input: ReceiptReviewInput,
    context: OrcaRlsContext,
    staffFinalization: boolean,
  ) {
    this.scope(context, 'asn_review.create');
    const normalized = reviewPayload(asnId, input);
    const actor =
      context.actorScope === 'PLATFORM' ? context.platformUserId : '';
    try {
      return await this.db
        .withOrcaContext(context, async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
          await tx.$queryRaw`SELECT id FROM inbound_shipments WHERE id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM inbound_receipts WHERE inbound_shipment_id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
          const receipt = await this.receipt(tx, asnId, context);
          const prior = await tx.receiptReview.findFirst({
            where: {
              tenantId: receipt.tenantId,
              operationKey: input.operationKey,
            },
          });
          if (prior) {
            if (
              prior.receiptId !== receipt.id ||
              prior.payloadHash !== normalized.hash ||
              prior.reviewedByPlatformUserId !== actor
            )
              throw reviewError(
                'CONFLICT',
                'This operation already belongs to a different review.',
              );
            return { result: project(prior), hasNewNotice: false };
          }
          const state = readiness(
            receipt,
            await this.hasEvidence(
              tx,
              receipt.id,
              receipt.receivingRound,
              staffFinalization,
            ),
          );
          const inspectionIds = receipt.counts
            .flatMap((c) =>
              c.records.flatMap((r) => r.inspections.map((q) => q.id)),
            )
            .sort();
          const discrepancyIds = receipt.discrepancies.map((d) => d.id).sort();
          if (
            !state.ready ||
            receipt.version !== input.expectedVersion ||
            JSON.stringify(inspectionIds) !==
              JSON.stringify(normalized.inspectionIds) ||
            JSON.stringify(discrepancyIds) !==
              JSON.stringify(normalized.discrepancyIds) ||
            (input.decision === 'APPROVE' && !state.canApprove)
          )
            throw reviewError(
              'CONFLICT',
              'Reload complete count, QC and discrepancy evidence before deciding.',
            );
          const now = this.clock.now();
          if (
            !Number.isFinite(now.getTime()) ||
            now < receipt.startedAt ||
            receipt.counts.some(
              (c) =>
                now < c.countedAt ||
                c.records.some((r) =>
                  r.inspections.some((q) => now < q.inspectedAt),
                ),
            )
          )
            throw reviewError(
              'CONFLICT',
              'Review must follow physical count and QC evidence.',
            );
          for (const record of receipt.counts.flatMap((c) => c.records)) {
            await tx.$queryRaw`SELECT id FROM receiving_records WHERE id=${record.id}::uuid FOR UPDATE`;
            await tx.$queryRaw`SELECT id FROM product_lots WHERE id=${record.lotId}::uuid FOR SHARE`;
            await tx.$queryRaw`SELECT id FROM products WHERE id=${record.orcaLot.productId}::uuid FOR SHARE`;
            if (input.decision === 'APPROVE') {
              const qc = record.inspections[0];
              if (!qc)
                throw reviewError(
                  'CONFLICT',
                  'The current physical QC proposal is unavailable.',
                );
              const photos = await tx.receiptEvidence.count({
                where: {
                  id: { in: qc.photoIds },
                  receivingRecordId: record.id,
                  verifiedAt: { not: null },
                  deletedAt: null,
                },
              });
              if (photos !== qc.photoIds.length)
                throw reviewError(
                  'CONFLICT',
                  'The QC photos must remain verified.',
                );
              const [calendar] = await tx.$queryRaw<
                { localDate: string }[]
              >`SELECT (${record.receivedAt}::timestamptz AT TIME ZONE time_zone)::date::text AS "localDate" FROM warehouses WHERE id=${record.warehouseId}::uuid`;
              if (!calendar)
                throw reviewError(
                  'NOT_FOUND',
                  'Warehouse calendar is unavailable.',
                );
              const lot = await tx.productLot.findUniqueOrThrow({
                where: { id: record.lotId },
                include: { orcaProduct: true },
              });
              const policy = await readAsnReceiptPolicy(
                tx,
                asnId,
                lot.productId,
              );
              const dates = countLotDates(
                {
                  lotCode: lot.lotCode,
                  receivedQty: record.receivedQty,
                  manufacturedOn: lot.manufacturedOn
                    ?.toISOString()
                    .slice(0, 10),
                  expiresOn: lot.expiresOn?.toISOString().slice(0, 10),
                },
                {
                  ...policy,
                  minimumPct: policy.minInboundShelfLifePct,
                },
                calendar.localDate,
              );
              if (
                qc.acceptedQty > 0 &&
                (dates.requiresQuarantine ||
                  !['SELLABLE', 'NEAR_EXPIRY'].includes(lot.status))
              )
                throw reviewError(
                  'CONFLICT',
                  'Accepted units are no longer eligible; return them for another inspection.',
                );
            }
          }
          const noStock =
            staffFinalization &&
            receipt.counts.every((count) =>
              count.records.every(
                ({ inspections: [qc] }) =>
                  qc && qc.acceptedQty === 0 && qc.quarantinedQty === 0,
              ),
            );
          const id = randomUUID(),
            notificationEventId = randomUUID();
          const review = await tx.receiptReview.create({
            data: {
              id,
              tenantId: receipt.tenantId,
              warehouseId: receipt.warehouseId,
              receiptId: receipt.id,
              operationKey: input.operationKey,
              payloadHash: normalized.hash,
              decision: input.decision,
              reason: normalized.reason,
              inspectionIds,
              discrepancyIds,
              receiptVersion: receipt.version + 1,
              receivingRound: receipt.receivingRound,
              reviewedByPlatformUserId: actor,
              reviewedAt: now,
              notificationEventId,
            },
          });
          for (const record of receipt.counts.flatMap((c) => c.records)) {
            const qc = record.inspections[0];
            if (!qc)
              throw reviewError(
                'CONFLICT',
                'The current physical QC proposal is unavailable.',
              );
            await tx.receivingRecord.update({
              where: { id: record.id },
              data:
                input.decision === 'APPROVE'
                  ? {
                      acceptedQty: qc.acceptedQty,
                      quarantinedQty: qc.quarantinedQty,
                      rejectedQty: qc.rejectedQty,
                      qcState: 'APPROVED',
                      approvedByPlatformUserId: actor,
                      evidenceKey: `receipt-review:${id}:${record.id}`,
                    }
                  : { qcState: 'PENDING' },
            });
          }
          await tx.inboundReceipt.update({
            where: { id: receipt.id },
            data: {
              version: { increment: 1 },
              status: noStock
                ? 'COMPLETED'
                : input.decision === 'APPROVE'
                  ? 'APPROVED'
                  : 'RECEIVING',
              ...(noStock ? { completedAt: now } : {}),
              ...(input.decision === 'RETURN'
                ? { receivingRound: { increment: 1 } }
                : {}),
            },
          });
          await tx.inboundShipment.update({
            where: { id: asnId },
            data: {
              version: { increment: 1 },
              status: noStock
                ? 'COMPLETED'
                : input.decision === 'APPROVE'
                  ? 'READY_FOR_PUTAWAY'
                  : 'RECEIVING',
            },
          });
          await tx.outboxEvent.createMany({
            data: [
              {
                id: notificationEventId,
                tenantId: receipt.tenantId,
                warehouseId: receipt.warehouseId,
                ownerScope: 'TENANT',
                aggregateType: 'receipt_review',
                aggregateId: id,
                type: 'receipt.reviewed',
                status: 'PENDING',
                schemaVersion: 1,
                payload: {
                  version: 1,
                  reviewId: id,
                  receiptId: receipt.id,
                  decision: input.decision,
                  receiptVersion: review.receiptVersion,
                },
              },
            ],
          });
          if (input.decision === 'APPROVE') {
            const records = receipt.counts.flatMap((count) => count.records);
            const quantity = (
              field: 'acceptedQty' | 'quarantinedQty' | 'rejectedQty',
            ) =>
              records.reduce(
                (sum, record) => sum + (record.inspections[0]?.[field] ?? 0),
                0,
              );
            const event: AsnReceivedEventV1 = {
              eventId: randomUUID(),
              eventType: ASN_RECEIVED_TOPIC,
              schemaVersion: 1,
              occurredAt: now.toISOString(),
              recordedAt: now.toISOString(),
              ownerScope: 'TENANT',
              tenantId: receipt.tenantId,
              warehouseId: receipt.warehouseId,
              payload: {
                asnId,
                asnCode: receipt.asn.asnCode,
                receiptId: receipt.id,
                reviewId: id,
                receiptVersion: review.receiptVersion,
                receivedQty: receipt.counts.reduce(
                  (sum, count) => sum + count.receivedQty,
                  0,
                ),
                acceptedQty: quantity('acceptedQty'),
                quarantinedQty: quantity('quarantinedQty'),
                rejectedQty: quantity('rejectedQty'),
              },
            };
            if (!isAsnReceivedEventV1(event))
              throw reviewError(
                'CONFLICT',
                'The physical receipt summary is invalid.',
              );
            // INSERT without RETURNING: Managers do not read the Owner's delivery claims.
            await tx.receiptNotification.createMany({
              data: [
                {
                  id: event.eventId,
                  tenantId: receipt.tenantId,
                  warehouseId: receipt.warehouseId,
                  reviewId: id,
                  payload: { ...event.payload },
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            });
            await tx.outboxEvent.createMany({
              data: [
                {
                  id: event.eventId,
                  tenantId: receipt.tenantId,
                  warehouseId: receipt.warehouseId,
                  ownerScope: 'TENANT',
                  aggregateType: 'receipt_review',
                  aggregateId: id,
                  type: ASN_RECEIVED_TOPIC,
                  schemaVersion: 1,
                  payload: { ...event, payload: { ...event.payload } },
                },
              ],
            });
          }
          return {
            result: project(review),
            hasNewNotice: input.decision === 'APPROVE',
          };
        })
        .then(({ result, hasNewNotice }) => {
          void this.realtime
            ?.publishWakeup('outbox_realtime')
            .catch(() => undefined);
          if (hasNewNotice) {
            void this.realtime
              ?.publishWakeup('asn_receipt_notification')
              .catch(() => {
                this.logger.warn({
                  code: 'RECEIPT_NOTIFICATION.EDGE_WAKEUP_FAILED',
                });
              });
          }
          return result;
        });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002', 'P2004', 'P2010', 'P2028', 'P2034'].includes(error.code)
      )
        throw reviewError(
          'CONFLICT',
          'Receipt evidence changed. Reload or retry the same decision.',
        );
      throw error;
    }
  }
  private async receipt(
    tx: Prisma.TransactionClient,
    asnId: string,
    context: OrcaRlsContext,
  ) {
    const receipt = await tx.inboundReceipt.findFirst({
      where: { inboundShipmentId: asnId, warehouseId: context.warehouseId },
      include,
    });
    if (!receipt)
      throw reviewError(
        'NOT_FOUND',
        'Receipt is outside this assigned warehouse.',
      );
    return {
      ...receipt,
      counts: receipt.counts.filter(
        (count) => count.receivingRound === receipt.receivingRound,
      ),
      discrepancies: receipt.discrepancies.filter(
        (report) => report.receivingRound === receipt.receivingRound,
      ),
    };
  }
  private scope(
    context: OrcaRlsContext,
    action: 'asn_review.read' | 'asn_review.create' | 'asn_review.update',
  ) {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.tenantId !== undefined ||
      !context.warehouseId ||
      context.action !== action
    )
      throw reviewError(
        'FORBIDDEN',
        'Current assigned warehouse review access is required.',
      );
  }
}
