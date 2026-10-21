import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaRlsContext } from '@orca/db';

import { InventoryClock } from '../adapters/inventory-clock';
import {
  cartonError,
  cartonPayload,
  type ReceiptCartonInput,
} from '../domain/receipt-cartons';

const projection = {
  id: true,
  reviewId: true,
  actualCartonCount: true,
  reason: true,
  confirmedAt: true,
} satisfies Prisma.ReceiptCartonConfirmationSelect;
export type ReceiptCartonResult = Prisma.ReceiptCartonConfirmationGetPayload<{
  select: typeof projection;
}>;

@Injectable()
export class ReceiptCartonService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
  ) {}

  async get(
    asnId: string,
    context: OrcaRlsContext,
  ): Promise<{
    receiptId: string;
    receiptVersion: number;
    canConfirm: boolean;
    confirmation: ReceiptCartonResult | null;
  }> {
    this.scope(context, 'asn_review.read');
    return this.db.withOrcaContext(context, async (tx) => {
      const receipt = await this.receipt(tx, asnId, context);
      const review = receipt.reviews[0];
      const confirmation = review
        ? await tx.receiptCartonConfirmation.findUnique({
            where: { reviewId: review.id },
            select: projection,
          })
        : null;
      return {
        receiptId: receipt.id,
        receiptVersion: receipt.version,
        canConfirm:
          receipt.status === 'APPROVED' &&
          review?.decision === 'APPROVE' &&
          review.receiptVersion === receipt.version &&
          !confirmation,
        confirmation,
      };
    });
  }

  async confirm(
    asnId: string,
    input: ReceiptCartonInput,
    context: OrcaRlsContext,
  ): Promise<ReceiptCartonResult> {
    this.scope(context, 'asn_review.create');
    const normalized = cartonPayload(asnId, input);
    try {
      return await this.db.withOrcaContext(context, async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
        await tx.$queryRaw`SELECT id FROM inbound_shipments WHERE id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM inbound_receipts WHERE inbound_shipment_id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
        const receipt = await this.receipt(tx, asnId, context);
        const review = receipt.reviews[0];
        const prior = await tx.receiptCartonConfirmation.findUnique({
          where: {
            tenantId_operationKey: {
              tenantId: receipt.tenantId,
              operationKey: input.operationKey,
            },
          },
        });
        if (prior) {
          if (
            prior.reviewId !== review?.id ||
            prior.payloadHash !== normalized.hash ||
            prior.confirmedByPlatformUserId !== context.platformUserId
          )
            throw cartonError('CONFLICT');
          return this.project(prior);
        }
        if (
          !review ||
          review.decision !== 'APPROVE' ||
          receipt.status !== 'APPROVED' ||
          review.receiptVersion !== receipt.version ||
          input.expectedVersion !== receipt.version
        )
          throw cartonError('CONFLICT');
        const now = this.clock.now();
        if (!Number.isFinite(now.getTime()) || now < review.reviewedAt)
          throw cartonError('CONFLICT');
        const id = randomUUID(),
          sourceEventId = randomUUID();
        // The SQL guard captures the historical contract internally; request bodies never choose it.
        await tx.receiptCartonConfirmation.createMany({
          data: [
            {
              id,
              tenantId: receipt.tenantId,
              warehouseId: receipt.warehouseId,
              reviewId: review.id,
              actualCartonCount: input.actualCartonCount,
              reason: normalized.reason,
              operationKey: input.operationKey,
              payloadHash: normalized.hash,
              confirmedByPlatformUserId: context.platformUserId,
              confirmedAt: now,
              sourceEventId,
            },
          ],
        });
        await tx.outboxEvent.createMany({
          data: [
            {
              id: sourceEventId,
              ownerScope: 'TENANT',
              tenantId: receipt.tenantId,
              warehouseId: receipt.warehouseId,
              aggregateType: 'receipt_cartons',
              aggregateId: id,
              type: 'inbound.cartons_confirmed',
              schemaVersion: 1,
              payload: { confirmationId: id },
            },
          ],
        });
        return tx.receiptCartonConfirmation.findUniqueOrThrow({
          where: { id },
          select: projection,
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002', 'P2004', 'P2010', 'P2028', 'P2034'].includes(error.code)
      )
        throw cartonError('CONFLICT');
      if (
        error instanceof Prisma.PrismaClientUnknownRequestError &&
        /PostgresError \{ code: "(?:23514|42501|55P03|40P01|40001)"/.test(
          error.message,
        )
      )
        throw cartonError('CONFLICT');
      throw error;
    }
  }

  private project(row: ReceiptCartonResult): ReceiptCartonResult {
    return {
      id: row.id,
      reviewId: row.reviewId,
      actualCartonCount: row.actualCartonCount,
      reason: row.reason,
      confirmedAt: row.confirmedAt,
    };
  }

  private async receipt(
    tx: Prisma.TransactionClient,
    asnId: string,
    context: OrcaRlsContext,
  ) {
    const receipt = await tx.inboundReceipt.findFirst({
      where: { inboundShipmentId: asnId, warehouseId: context.warehouseId },
      select: {
        id: true,
        tenantId: true,
        warehouseId: true,
        version: true,
        status: true,
        reviews: {
          orderBy: { receiptVersion: 'desc' },
          take: 1,
          select: {
            id: true,
            decision: true,
            receiptVersion: true,
            reviewedAt: true,
          },
        },
      },
    });
    if (!receipt) throw cartonError('NOT_FOUND');
    return receipt;
  }
  private scope(
    context: OrcaRlsContext,
    action: 'asn_review.read' | 'asn_review.create',
  ): asserts context is Extract<OrcaRlsContext, { actorScope: 'PLATFORM' }> {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.tenantId !== undefined ||
      !context.warehouseId ||
      context.action !== action
    )
      throw cartonError('FORBIDDEN');
  }
}
