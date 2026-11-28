import {
  readAsnReceiptPolicy,
  requireAsnReceiptPolicy,
  type AsnReceiptPolicy,
} from '../domain/asn-receipt-policy';
import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaRlsContext } from '@orca/db';

import { InventoryClock } from '../adapters/inventory-clock';
import {
  countError,
  countLotDates,
  countPayloadHash,
  type ReceiptCountInput,
} from '../domain/receipt-count';

const countInclude = {
  records: {
    orderBy: { id: 'asc' as const },
    select: {
      id: true,
      receivedQty: true,
      quarantinedQty: true,
      qcState: true,
      orcaLot: {
        select: {
          id: true,
          lotCode: true,
          codeSource: true,
          manufacturedOn: true,
          expiresOn: true,
          status: true,
        },
      },
    },
  },
} satisfies Prisma.ReceiptCountInclude;
type CountRow = Prisma.ReceiptCountGetPayload<{ include: typeof countInclude }>;

function projectCount(row: CountRow) {
  return {
    id: row.id,
    receiptId: row.receiptId,
    inboundLineId: row.inboundLineId,
    receivedQty: row.receivedQty,
    receiptVersion: row.receiptVersion,
    countedAt: row.countedAt,
    lots: row.records.map((record) => ({
      recordId: record.id,
      lotId: record.orcaLot.id,
      lotCode: record.orcaLot.lotCode,
      lotCodeSource: record.orcaLot.codeSource,
      receivedQty: record.receivedQty,
      quarantinedQty: record.quarantinedQty,
      qcState: record.qcState,
      manufacturedOn:
        record.orcaLot.manufacturedOn?.toISOString().slice(0, 10) ?? null,
      expiresOn: record.orcaLot.expiresOn?.toISOString().slice(0, 10) ?? null,
      lotStatus: record.orcaLot.status,
    })),
  };
}

/** UC-38 counts observed goods. QC approval and stock posting are separate commands. */
@Injectable()
export class ReceiptCountService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
  ) {}

  async get(
    asnId: string,
    context: OrcaRlsContext,
    includePolicySource = false,
  ) {
    this.scope(context, 'asn.read');
    return this.db.withOrcaContext(context, async (tx) => {
      const receipt = await tx.inboundReceipt.findFirst({
        where: { inboundShipmentId: asnId, warehouseId: context.warehouseId },
        select: {
          id: true,
          version: true,
          receivingRound: true,
          status: true,
          reviews: {
            orderBy: { receiptVersion: 'desc' },
            take: 1,
            select: {
              id: true,
              decision: true,
              reason: true,
              reviewedAt: true,
              receiptVersion: true,
            },
          },
          asn: {
            select: {
              id: true,
              asnCode: true,
              cartonCount: true,
              status: true,
              orcaInboundLineInboundShipmentId: {
                orderBy: { lineNo: 'asc' },
                select: {
                  id: true,
                  lineNo: true,
                  declaredQty: true,
                  productId: true,
                  orcaProduct: {
                    select: {
                      sku: true,
                      name: true,
                      trackLot: true,
                      manufactureRequired: true,
                      trackExpiry: true,
                      barcode: true,
                      shelfLifeDays: true,
                      minInboundShelfLifePct: true,
                    },
                  },
                },
              },
            },
          },
          counts: { include: countInclude },
        },
      });
      if (!receipt)
        throw countError(
          'NOT_FOUND',
          'An arrived receipt was not found in this warehouse.',
        );
      const rows = await tx.$queryRaw<
        { productId: string; policy: AsnReceiptPolicy | null }[]
      >`
        SELECT product_id AS "productId", public.orca_asn_receipt_policy(${asnId}::uuid,product_id) AS policy
        FROM (SELECT DISTINCT product_id FROM inbound_lines WHERE inbound_shipment_id=${asnId}::uuid) products
      `;
      const policies = new Map(rows.map((row) => [row.productId, row.policy]));
      return {
        receiptId: receipt.id,
        version: receipt.version,
        receivingRound: receipt.receivingRound,
        lastReview: receipt.reviews[0] ?? null,
        status: receipt.status,
        asnId: receipt.asn.id,
        asnCode: receipt.asn.asnCode,
        cartonCount: receipt.asn.cartonCount,
        asnStatus: receipt.asn.status,
        lines: receipt.asn.orcaInboundLineInboundShipmentId.map((line) => {
          const count = receipt.counts.find(
            (row) =>
              row.inboundLineId === line.id &&
              row.receivingRound === receipt.receivingRound,
          );
          const policy = requireAsnReceiptPolicy(policies.get(line.productId));
          return {
            id: line.id,
            lineNo: line.lineNo,
            sku: line.orcaProduct.sku,
            barcode: line.orcaProduct.barcode,
            productName: line.orcaProduct.name,
            declaredQty: line.declaredQty,
            trackLot: policy.trackLot,
            manufactureRequired: policy.manufactureRequired,
            trackExpiry: policy.trackExpiry,
            shelfLifeDays: policy.shelfLifeDays,
            minInboundShelfLifePct: policy.minInboundShelfLifePct,
            ...(includePolicySource
              ? {
                  productId: line.productId,
                  policySource: policy.source,
                  minOutboundDays: policy.minOutboundDays,
                  nearExpiryDays: policy.nearExpiryDays,
                }
              : {}),
            count: count ? projectCount(count) : null,
          };
        }),
      };
    });
  }

  async record(
    asnId: string,
    input: ReceiptCountInput,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'asn_count.create');
    const payloadHash = countPayloadHash(asnId, input, true);
    const warehouseId = context.warehouseId!;
    const actorId =
      context.actorScope === 'PLATFORM' ? context.platformUserId : undefined;
    try {
      return await this.db.withOrcaContext(context, async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
        // Keep arrival/cancellation/count lock order: ASN, then its receipt.
        await tx.$queryRaw`SELECT id FROM inbound_shipments WHERE id=${asnId}::uuid AND warehouse_id=${warehouseId}::uuid FOR UPDATE`;
        const asn = await tx.inboundShipment.findFirst({
          where: { id: asnId, warehouseId },
        });
        if (!asn)
          throw countError('NOT_FOUND', 'ASN was not found in this warehouse.');
        await tx.$queryRaw`SELECT id FROM inbound_receipts WHERE inbound_shipment_id=${asnId}::uuid AND warehouse_id=${warehouseId}::uuid FOR UPDATE`;
        const receipt = await tx.inboundReceipt.findFirst({
          where: {
            inboundShipmentId: asnId,
            warehouseId,
            tenantId: asn.tenantId,
          },
        });
        if (!receipt)
          throw countError(
            'INVALID_STATE',
            'Check in the ASN before counting physical goods.',
          );
        const prior = await tx.receiptCount.findFirst({
          where: { tenantId: asn.tenantId, operationKey: input.operationKey },
          include: countInclude,
        });
        if (prior) {
          if (prior.receivingRound !== receipt.receivingRound)
            throw countError(
              'STALE',
              'This count belongs to a previous receiving round. Start a new count.',
            );
          if (
            prior.receiptId !== receipt.id ||
            prior.payloadHash !== payloadHash
          )
            throw countError(
              'KEY_CONFLICT',
              'The operation key was already used for different count data.',
            );
          return projectCount(prior);
        }
        if (
          !['ARRIVED', 'RECEIVING'].includes(asn.status) ||
          receipt.status !== 'RECEIVING'
        )
          throw countError(
            'INVALID_STATE',
            'This receipt no longer accepts initial counts.',
          );
        if (receipt.version !== input.expectedVersion)
          throw countError(
            'STALE',
            'The receipt changed. Reload before saving the count.',
          );
        const line = await tx.inboundLine.findFirst({
          where: {
            id: input.inboundLineId,
            inboundShipmentId: asnId,
            tenantId: asn.tenantId,
            warehouseId,
          },
          select: {
            productId: true,
          },
        });
        if (!line)
          throw countError(
            'NOT_FOUND',
            'The line does not belong to this arrived notice.',
          );
        if (
          (await tx.receiptCount.count({
            where: {
              receiptId: receipt.id,
              inboundLineId: input.inboundLineId,
              receivingRound: receipt.receivingRound,
            },
          })) ||
          (await tx.receivingRecord.count({
            where: {
              inboundLineId: input.inboundLineId,
              OR: [
                { countId: null },
                { orcaCount: { receivingRound: receipt.receivingRound } },
              ],
            },
          }))
        )
          throw countError(
            'ALREADY_COUNTED',
            'Actual count evidence already exists. Use reviewed corrections instead of overwriting it.',
          );
        const policy = await readAsnReceiptPolicy(tx, asnId, line.productId);
        if (
          input.receivedQty > 0 &&
          (policy.trackLot
            ? input.lots.length === 0 && input.generateLotCodes !== true
            : input.lots.length !== 0)
        )
          throw countError(
            'INVALID_LOT',
            'Tracked SKUs require lot details or system-generated receiving codes; untracked SKUs use a server-generated receiving reference.',
          );
        if (
          input.lots.some((lot) => !lot.lotCode?.trim()) &&
          input.generateLotCodes !== true
        )
          throw countError(
            'INVALID_LOT',
            'Missing lot codes must be generated by the receiving system.',
          );
        const physicalLots =
          !policy.trackLot && input.receivedQty > 0
            ? [
                {
                  lotCode: `RCV-${input.operationKey}`,
                  receivedQty: input.receivedQty,
                  codeSource: 'RECEIVING' as const,
                },
              ]
            : input.receivedQty > 0 &&
                input.lots.length === 0 &&
                input.generateLotCodes === true
              ? [
                  {
                    lotCode: `RCV-${input.operationKey}`,
                    receivedQty: input.receivedQty,
                    codeSource: 'RECEIVING' as const,
                  },
                ]
              : input.lots.map((lot, index) => {
                  const lotCode = lot.lotCode?.trim();
                  return {
                    ...lot,
                    lotCode:
                      lotCode || `RCV-${input.operationKey}-L${index + 1}`,
                    codeSource: lotCode
                      ? ('PACKAGING' as const)
                      : ('RECEIVING' as const),
                  };
                });
        const now = this.clock.now();
        if (!Number.isFinite(now.getTime()) || now < receipt.startedAt)
          throw countError(
            'INVALID_STATE',
            'Count time must follow physical check-in.',
          );
        const [calendar] = await tx.$queryRaw<
          { localDate: string }[]
        >`SELECT (${now}::timestamptz AT TIME ZONE time_zone)::date::text AS "localDate" FROM warehouses WHERE id=${warehouseId}::uuid`;
        if (!calendar)
          throw countError('NOT_FOUND', 'Warehouse calendar was not found.');
        const lotCodes = physicalLots.map((lot) => lot.lotCode.trim());
        if (lotCodes.length)
          await tx.$queryRaw`
          SELECT id FROM product_lots WHERE tenant_id=${asn.tenantId}::uuid AND product_id=${line.productId}::uuid
            AND lot_code=ANY(${lotCodes}::text[]) ORDER BY id FOR SHARE
        `;
        const existing = await tx.productLot.findMany({
          where: {
            tenantId: asn.tenantId,
            productId: line.productId,
            lotCode: { in: physicalLots.map((lot) => lot.lotCode.trim()) },
          },
        });
        const lots = physicalLots.map((lot) => {
          const recorded = existing.find(
            (row) => row.lotCode === lot.lotCode.trim(),
          );
          return {
            input: lot,
            recorded,
            dates: countLotDates(
              lot,
              {
                ...policy,
                minimumPct: policy.minInboundShelfLifePct,
              },
              calendar.localDate,
              recorded,
            ),
          };
        });
        const count = await tx.receiptCount.create({
          data: {
            tenantId: asn.tenantId,
            warehouseId,
            receiptId: receipt.id,
            inboundLineId: input.inboundLineId,
            receivedQty: input.receivedQty,
            operationKey: input.operationKey,
            payloadHash,
            countedByPlatformUserId: actorId!,
            countedAt: now,
            receiptVersion: receipt.version + 1,
            receivingRound: receipt.receivingRound,
          },
        });
        for (const lot of lots) {
          const expired =
            lot.dates.expiresOn !== null &&
            lot.dates.expiresOn.getTime() <= Date.parse(calendar.localDate);
          const recorded =
            lot.recorded ??
            (await tx.productLot.create({
              data: {
                tenantId: asn.tenantId,
                productId: line.productId,
                lotCode: lot.input.lotCode.trim(),
                codeSource: lot.input.codeSource,
                manufacturedOn: lot.dates.manufacturedOn,
                expiresOn: lot.dates.expiresOn,
                firstReceivedAt: now,
                status: expired
                  ? 'EXPIRED'
                  : lot.dates.requiresQuarantine
                    ? 'QUARANTINE'
                    : 'SELLABLE',
              },
            }));
          const quarantined =
            lot.dates.requiresQuarantine ||
            !['SELLABLE', 'NEAR_EXPIRY'].includes(recorded.status);
          await tx.receivingRecord.create({
            data: {
              tenantId: asn.tenantId,
              warehouseId,
              receiptId: receipt.id,
              countId: count.id,
              inboundLineId: input.inboundLineId,
              lotId: recorded.id,
              receivedQty: lot.input.receivedQty,
              acceptedQty: 0,
              rejectedQty: 0,
              quarantinedQty: quarantined ? lot.input.receivedQty : 0,
              qcState: 'PENDING',
              receivedByPlatformUserId: actorId!,
              receivedAt: now,
              operationKey: `asn-count:${count.id}:${recorded.id}`,
            },
          });
        }
        await tx.inboundShipment.update({
          where: { id: asnId },
          data: { status: 'RECEIVING', version: { increment: 1 } },
        });
        await tx.inboundReceipt.update({
          where: { id: receipt.id },
          data: { version: { increment: 1 } },
        });
        await tx.outboxEvent.createMany({
          data: [
            {
              id: randomUUID(),
              ownerScope: 'TENANT',
              tenantId: asn.tenantId,
              warehouseId,
              type: 'receipt.counted',
              aggregateType: 'receipt_count',
              aggregateId: count.id,
              payload: {
                version: 1,
                asnId,
                receiptId: receipt.id,
                countId: count.id,
                inboundLineId: input.inboundLineId,
                receivedQty: input.receivedQty,
                actorUserId: actorId!,
                countedAt: now.toISOString(),
              },
            },
          ],
        });
        return projectCount(
          await tx.receiptCount.findUniqueOrThrow({
            where: { id: count.id },
            include: countInclude,
          }),
        );
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002')
          throw countError(
            'KEY_CONFLICT',
            'Count or lot evidence changed concurrently. Reload and retry the same operation.',
          );
        if (
          error.code === 'P2034' ||
          (error.code === 'P2010' &&
            ['55P03', '40P01', '40001'].includes(String(error.meta?.['code'])))
        )
          throw countError(
            'STALE',
            'The receipt is being changed. Retry the same count.',
          );
      }
      throw error;
    }
  }

  private scope(
    context: OrcaRlsContext,
    action: 'asn.read' | 'asn_count.create',
  ): void {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.action !== action ||
      !context.warehouseId ||
      context.tenantId !== undefined
    )
      throw countError('FORBIDDEN', 'Assigned warehouse access is required.');
  }
}
