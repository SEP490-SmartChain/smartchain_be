import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma, type InboundDiscrepancy } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';
import { InventoryClock } from '../adapters/inventory-clock';
import {
  discrepancyError,
  discrepancyPayload,
  type ReceiptDiscrepancyInput,
} from '../domain/receipt-discrepancy';

function project(row: InboundDiscrepancy) {
  return {
    id: row.id,
    inboundLineId: row.inboundLineId!,
    receivingRecordId: row.receivingRecordId,
    discrepancyType: row.discrepancyType,
    qty: row.qty,
    reason: row.reason,
    photoIds: row.photoIds,
    receiptVersion: row.receiptVersion!,
    status: row.status,
    reportedAt: row.createdAt,
  };
}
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
          orcaLot: { select: { lotCode: true } },
          inspections: {
            orderBy: { inspectionVersion: 'desc' as const },
            take: 1,
          },
        },
      },
    },
  },
} satisfies Prisma.InboundReceiptInclude;
type Receipt = Prisma.InboundReceiptGetPayload<{ include: typeof include }>;
function preview(receipt: Receipt) {
  const ready =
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
  const lines = receipt.asn.orcaInboundLineInboundShipmentId.map((line) => {
    const count = receipt.counts.find((c) => c.inboundLineId === line.id);
    const exceptions = (count?.records ?? []).flatMap((record) => {
      const qc = record.inspections[0];
      return qc &&
        qc.status === 'PROPOSED' &&
        qc.quarantinedQty + qc.rejectedQty > 0
        ? [
            {
              receivingRecordId: record.id,
              lotCode: record.orcaLot.lotCode,
              discrepancyType: qc.reasonCode,
              qty: qc.quarantinedQty + qc.rejectedQty,
              reason: qc.reason,
              photoIds: qc.photoIds,
            },
          ]
        : [];
    });
    return {
      inboundLineId: line.id,
      lineNo: line.lineNo,
      // Keep the legacy nullable field closed; clients use the server-derived variance.
      declaredQty: null,
      variance:
        ready && count && count.receivedQty !== line.declaredQty
          ? {
              discrepancyType:
                count.receivedQty < line.declaredQty
                  ? ('SHORT' as const)
                  : ('OVER' as const),
              qty: Math.abs(count.receivedQty - line.declaredQty),
            }
          : null,
      receivedQty: count?.receivedQty ?? null,
      exceptions,
    };
  });
  return { ready, lines };
}
/** UC-40 reports actual variance; UC-41 approval and inventory effects are separate commands. */
@Injectable()
export class ReceiptDiscrepancyService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  async get(asnId: string, context: OrcaRlsContext) {
    this.scope(context, 'asn_discrepancy.read');
    return this.db.withOrcaContext(context, async (tx) => {
      const receipt = await this.receipt(tx, asnId, context);
      const items = await tx.inboundDiscrepancy.findMany({
        where: {
          receiptId: receipt.id,
          receivingRound: receipt.receivingRound,
          sourceRef: { not: null },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return {
        receiptId: receipt.id,
        receiptVersion: receipt.version,
        asnId: receipt.inboundShipmentId,
        asnStatus: receipt.asn.status,
        ...preview(receipt),
        items: items.map(project),
      };
    });
  }
  async report(
    asnId: string,
    input: ReceiptDiscrepancyInput,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'asn_discrepancy.create');
    const normalized = discrepancyPayload(asnId, input);
    const actor =
      context.actorScope === 'PLATFORM' ? context.platformUserId : '';
    try {
      return await this.db
        .withOrcaContext(context, async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
          await tx.$queryRaw`SELECT id FROM inbound_shipments WHERE id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM inbound_receipts WHERE inbound_shipment_id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
          const receipt = await this.receipt(tx, asnId, context);
          const prior = await tx.inboundDiscrepancy.findFirst({
            where: {
              tenantId: receipt.tenantId,
              operationKey: input.operationKey,
            },
          });
          if (prior) {
            if (prior.receivingRound !== receipt.receivingRound)
              throw discrepancyError(
                'CONFLICT',
                'This report belongs to a previous receiving round.',
              );
            if (
              prior.receiptId !== receipt.id ||
              prior.payloadHash !== normalized.hash ||
              prior.reportedByPlatformUserId !== actor
            )
              throw discrepancyError(
                'CONFLICT',
                'The operation already refers to a different report.',
              );
            return {
              view: project(prior),
              replay: true as const,
              tenantId: receipt.tenantId,
              warehouseId: receipt.warehouseId,
              receiptId: receipt.id,
              asnId,
            };
          }
          if (
            receipt.status !== 'RECEIVING' ||
            !['RECEIVING', 'DISCREPANCY'].includes(receipt.asn.status) ||
            receipt.version !== input.expectedVersion
          )
            throw discrepancyError(
              'CONFLICT',
              'Reload the current open receipt before reporting.',
            );
          if (!preview(receipt).ready)
            throw discrepancyError(
              'CONFLICT',
              'Finish every physical line count and quality inspection before reporting.',
            );
          const count = receipt.counts.find(
            (c) => c.inboundLineId === normalized.inboundLineId,
          );
          const line = receipt.asn.orcaInboundLineInboundShipmentId.find(
            (l) => l.id === normalized.inboundLineId,
          );
          if (!count || !line)
            throw discrepancyError(
              'NOT_FOUND',
              'The counted ASN line was not found.',
            );
          let qty: number,
            sourceRef: string,
            photoIds: string[] = [];
          if (['SHORT', 'OVER'].includes(input.discrepancyType)) {
            qty =
              input.discrepancyType === 'SHORT'
                ? line.declaredQty - count.receivedQty
                : count.receivedQty - line.declaredQty;
            sourceRef = `count:${count.id}:${input.discrepancyType}`;
          } else {
            const record = count.records.find(
                (r) => r.id === normalized.receivingRecordId,
              ),
              qc = record?.inspections[0];
            if (
              !qc ||
              qc.status !== 'PROPOSED' ||
              qc.reasonCode !== input.discrepancyType
            )
              throw discrepancyError(
                'INVALID',
                'Select the exception recorded by the current quality inspection.',
              );
            qty = qc.quarantinedQty + qc.rejectedQty;
            sourceRef = `inspection:${qc.id}:${input.discrepancyType}`;
            photoIds = qc.photoIds;
          }
          if (qty <= 0)
            throw discrepancyError(
              'INVALID',
              'No physical discrepancy of this type exists.',
            );
          if (
            await tx.inboundDiscrepancy.count({
              where: { receiptId: receipt.id, sourceRef },
            })
          )
            throw discrepancyError(
              'CONFLICT',
              'This physical discrepancy was already reported.',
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
            throw discrepancyError(
              'CONFLICT',
              'Report time must follow the physical evidence.',
            );
          const report = await tx.inboundDiscrepancy.create({
            data: {
              tenantId: receipt.tenantId,
              warehouseId: receipt.warehouseId,
              receiptId: receipt.id,
              inboundLineId: line.id,
              receivingRecordId: normalized.receivingRecordId,
              discrepancyType: input.discrepancyType,
              qty,
              reason: normalized.reason,
              sourceRef,
              photoIds,
              operationKey: input.operationKey,
              payloadHash: normalized.hash,
              reportedByPlatformUserId: actor,
              receiptVersion: receipt.version + 1,
              receivingRound: receipt.receivingRound,
              status: 'OPEN',
              createdAt: now,
            },
          });
          await tx.inboundReceipt.update({
            where: { id: receipt.id },
            data: { version: { increment: 1 } },
          });
          await tx.inboundShipment.update({
            where: { id: asnId },
            data: { status: 'DISCREPANCY', version: { increment: 1 } },
          });
          return {
            view: project(report),
            replay: false as const,
            tenantId: receipt.tenantId,
            warehouseId: receipt.warehouseId,
            receiptId: receipt.id,
            asnId,
          };
        })
        .then((res) => {
          if (!res.replay) {
            void this.realtime
              ?.emitDomainSignal({
                dedupKey: `receipt-discrepancy:${res.view.id}`,
                topic: 'receipt.discrepancy_reported',
                tenantId: res.tenantId,
                warehouseId: res.warehouseId,
                payload: {
                  discrepancyId: res.view.id,
                  receiptId: res.receiptId,
                  asnId: res.asnId,
                  discrepancyType: res.view.discrepancyType,
                  qty: res.view.qty,
                  reason: res.view.reason,
                },
              })
              .catch(() => undefined);
          }
          return res.view;
        });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002', 'P2004', 'P2010', 'P2028', 'P2034'].includes(error.code)
      )
        throw discrepancyError(
          'CONFLICT',
          'Receipt evidence changed. Reload or retry the same report.',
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
      throw discrepancyError(
        'NOT_FOUND',
        'An arrived receipt was not found in this warehouse.',
      );
    return {
      ...receipt,
      counts: receipt.counts.filter(
        (count) => count.receivingRound === receipt.receivingRound,
      ),
    };
  }
  private scope(
    context: OrcaRlsContext,
    action: 'asn_discrepancy.read' | 'asn_discrepancy.create',
  ) {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.tenantId !== undefined ||
      !context.warehouseId ||
      context.action !== action
    )
      throw discrepancyError(
        'FORBIDDEN',
        'Current assigned warehouse access is required.',
      );
  }
}
