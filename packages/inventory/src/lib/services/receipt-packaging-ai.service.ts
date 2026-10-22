import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  EvidenceStorage,
  PackagingAi,
  type EvidenceObject,
} from '@orca/shared';

import { InventoryClock } from '../adapters/inventory-clock';
import { countLotDates } from '../domain/receipt-count';
import {
  PACKAGING_SOURCE,
  normalizePackagingAcceptance,
  packagingError,
  packagingRequestHash,
  readPackagingProposal,
  type PackagingAcceptance,
  type PackagingAvailability,
  type PackagingProjection,
  type PackagingProposal,
  type PackagingRequest,
} from '../domain/receipt-packaging-ai';

@Injectable()
export class ReceiptPackagingAiService {
  constructor(
    private readonly db: PrismaService,
    private readonly storage: EvidenceStorage,
    private readonly ai: PackagingAi,
    private readonly clock: InventoryClock,
  ) {}

  async availability(
    asnId: string,
    context: OrcaRlsContext,
  ): Promise<PackagingAvailability> {
    this.scope(context, 'read');
    return this.db.withOrcaContext(context, async (tx) => {
      const receipt = await this.receipt(tx, asnId, context);
      const enabled =
        this.ai.isEnabled() &&
        typeof this.storage.readVerifiedImage === 'function';
      const images = enabled
        ? await tx.receiptEvidence.findMany({
            where: {
              receiptId: receipt.id,
              tenantId: receipt.tenantId,
              warehouseId: receipt.warehouseId,
              receivingRound: receipt.receivingRound,
              receivingRecordId: null,
              uploadedByPlatformUserId: this.actor(context),
              verifiedAt: { not: null },
              deletedAt: null,
              contentType: { in: ['image/png', 'image/jpeg', 'image/webp'] },
              fileSizeBytes: { lte: 4 * 1024 * 1024 },
            },
            select: { id: true, createdAt: true, note: true },
            orderBy: { createdAt: 'desc' },
            take: 10,
          })
        : [];
      return {
        enabled,
        images: images.map((image) => ({
          id: image.id,
          createdAt: image.createdAt.toISOString(),
          note: image.note,
        })),
      };
    });
  }

  async request(
    asnId: string,
    input: PackagingRequest,
    context: OrcaRlsContext,
  ): Promise<
    | { outcome: 'SUGGESTION'; suggestion: PackagingProjection }
    | { outcome: 'DISABLED'; manualEntryAvailable: true }
  > {
    this.scope(context, 'create');
    const hash = packagingRequestHash(asnId, input);
    const claim = await this.write(context, async (tx) => {
      const receipt = await this.receipt(tx, asnId, context, true);
      const prior = await tx.aISuggestion.findFirst({
        where: {
          id: input.operationKey,
          warehouseId: context.warehouseId,
          sourceRefType: PACKAGING_SOURCE,
        },
      });
      if (prior) {
        const p = readPackagingProposal(prior.proposal);
        if (
          p.requestHash !== hash ||
          p.asnId !== asnId ||
          prior.sourceRefId !== receipt.id
        )
          throw packagingError('CONFLICT');
        await this.source(tx, asnId, p, context, receipt);
        return { row: prior, fresh: false, object: null };
      }
      if (receipt.version !== input.expectedVersion)
        throw packagingError('STALE');
      const p: PackagingProposal = {
        v: 1,
        state: 'RUNNING',
        actorId: this.actor(context),
        asnId,
        inboundLineId: input.inboundLineId,
        evidenceId: input.evidenceId,
        evidenceSha256: '',
        receiptVersion: receipt.version,
        receivingRound: receipt.receivingRound,
        sourceVersion: receipt.updatedAt.toISOString(),
        requestHash: hash,
      };
      const source = await this.source(tx, asnId, p, context, receipt, true);
      p.evidenceSha256 = source.evidence.sha256;
      if (!this.ai.isEnabled() || !this.storage.readVerifiedImage) return null;
      const row = await tx.aISuggestion.create({
        data: {
          id: input.operationKey,
          tenantId: receipt.tenantId,
          warehouseId: receipt.warehouseId,
          sourceRefType: PACKAGING_SOURCE,
          sourceRefId: receipt.id,
          modelVersion: 'NOT_INFERRED',
          confidence: new Prisma.Decimal(0),
          status: 'PENDING',
          proposal: { ...p },
        },
      });
      return { row, fresh: true, object: source.object };
    });
    if (!claim) return { outcome: 'DISABLED', manualEntryAvailable: true };
    if (!claim.fresh || !claim.object)
      return { outcome: 'SUGGESTION', suggestion: this.project(claim.row) };
    const p = readPackagingProposal(claim.row.proposal);
    let result: Awaited<ReturnType<PackagingAi['readPackaging']>>;
    try {
      const read = this.storage.readVerifiedImage;
      if (!read) throw packagingError('CONFLICT');
      const bytes = await read.call(
        this.storage,
        claim.object,
        4 * 1024 * 1024,
      );
      // Storage I/O may outlive a revoke/count; recheck before provider egress.
      await this.db.withOrcaContext(context, async (tx) => {
        const r = await this.receipt(tx, asnId, context);
        await this.source(tx, asnId, p, context, r);
      });
      result = await this.ai.readPackaging({
        actorOwnerRef: this.actor(context),
        tenantId: claim.row.tenantId ?? '',
        warehouseId: claim.row.warehouseId ?? '',
        sourceRefId: claim.row.sourceRefId,
        sourceVersion: p.sourceVersion,
        mediaType: this.imageType(claim.object.contentType),
        bytes,
      });
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        typeof error.code === 'string' &&
        error.code.startsWith('INBOUND.PACKAGING_')
      )
        throw error;
      result = { status: 'UNAVAILABLE', manualEntryAvailable: true };
    }
    const row = await this.write(context, async (tx) => {
      const r = await this.receipt(tx, asnId, context, true);
      await this.source(tx, asnId, p, context, r);
      const current = await tx.aISuggestion.findFirst({
        where: {
          id: claim.row.id,
          sourceRefType: PACKAGING_SOURCE,
          warehouseId: context.warehouseId,
        },
      });
      if (!current) throw packagingError('NOT_FOUND');
      if (readPackagingProposal(current.proposal).state !== 'RUNNING')
        return current;
      return result.status === 'PENDING'
        ? tx.aISuggestion.update({
            where: { id: current.id },
            data: {
              modelVersion: result.model,
              confidence: new Prisma.Decimal(result.suggestion.confidence),
              proposal: {
                ...p,
                state: 'READY',
                inferenceId: result.inferenceId,
                result: {
                  lotText: result.suggestion.lotText,
                  expiryText: result.suggestion.expiryText,
                },
              },
            },
          })
        : tx.aISuggestion.update({
            where: { id: current.id },
            data: {
              proposal: { ...p, state: 'FALLBACK', reason: result.status },
            },
          });
    });
    return { outcome: 'SUGGESTION', suggestion: this.project(row) };
  }

  async get(
    asnId: string,
    id: string,
    context: OrcaRlsContext,
  ): Promise<PackagingProjection> {
    this.scope(context, 'read');
    return this.db.withOrcaContext(context, async (tx) => {
      const r = await this.receipt(tx, asnId, context);
      const row = await tx.aISuggestion.findFirst({
        where: {
          id,
          warehouseId: context.warehouseId,
          sourceRefType: PACKAGING_SOURCE,
          sourceRefId: r.id,
        },
      });
      if (!row) throw packagingError('NOT_FOUND');
      await this.source(
        tx,
        asnId,
        readPackagingProposal(row.proposal),
        context,
        r,
      );
      return this.project(row);
    });
  }

  async accept(
    asnId: string,
    id: string,
    input: PackagingAcceptance,
    context: OrcaRlsContext,
  ): Promise<PackagingProjection> {
    this.scope(context, 'update');
    const values = normalizePackagingAcceptance(input);
    return this.write(context, async (tx) => {
      const r = await this.receipt(tx, asnId, context, true);
      const row = await tx.aISuggestion.findFirst({
        where: {
          id,
          warehouseId: context.warehouseId,
          sourceRefType: PACKAGING_SOURCE,
          sourceRefId: r.id,
        },
      });
      if (!row) throw packagingError('NOT_FOUND');
      const p = readPackagingProposal(row.proposal);
      const source = await this.source(tx, asnId, p, context, r);
      if (row.status === 'ACCEPTED') {
        if (
          !p.accepted ||
          p.accepted.lotCode !== values.lotCode ||
          p.accepted.manufacturedOn !== values.manufacturedOn ||
          p.accepted.expiresOn !== values.expiresOn
        )
          throw packagingError('CONFLICT');
        return this.project(row);
      }
      if (row.status !== 'PENDING' || p.state !== 'READY')
        throw packagingError('CONFLICT');
      const localDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: source.timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(this.clock.now());
      const dates = countLotDates(
        {
          receivedQty: 1,
          ...(values.lotCode ? { lotCode: values.lotCode } : {}),
          ...(values.manufacturedOn
            ? { manufacturedOn: values.manufacturedOn }
            : {}),
          ...(values.expiresOn ? { expiresOn: values.expiresOn } : {}),
        },
        {
          manufactureRequired: source.product.manufactureRequired,
          trackExpiry: source.product.trackExpiry,
          shelfLifeDays: source.product.shelfLifeDays,
          minimumPct: Number(source.product.minInboundShelfLifePct),
        },
        localDate,
      );
      const accepted = {
        ...values,
        requiresQuarantine: dates.requiresQuarantine,
      };
      return this.project(
        await tx.aISuggestion.update({
          where: { id: row.id },
          data: {
            status: 'ACCEPTED',
            reviewedAt: this.clock.now(),
            reviewedByOwnerRef: `platform:${this.actor(context)}`,
            proposal: { ...p, accepted },
          },
        }),
      );
    });
  }

  private async receipt(
    tx: Prisma.TransactionClient,
    asnId: string,
    context: OrcaRlsContext,
    lock = false,
  ) {
    if (lock) {
      await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
      await tx.$queryRaw`SELECT id FROM inbound_shipments WHERE id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM inbound_receipts WHERE inbound_shipment_id=${asnId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
    }
    const row = await tx.inboundReceipt.findFirst({
      where: { inboundShipmentId: asnId, warehouseId: context.warehouseId },
      include: { asn: { select: { status: true } } },
    });
    if (!row) throw packagingError('NOT_FOUND');
    if (
      row.status !== 'RECEIVING' ||
      !['ARRIVED', 'RECEIVING'].includes(row.asn.status)
    )
      throw packagingError('STALE');
    return row;
  }
  private async source(
    tx: Prisma.TransactionClient,
    asnId: string,
    p: PackagingProposal,
    context: OrcaRlsContext,
    r: {
      id: string;
      tenantId: string;
      warehouseId: string;
      version: number;
      receivingRound: number;
    },
    initial = false,
  ) {
    if (
      p.actorId !== this.actor(context) ||
      p.asnId !== asnId ||
      p.receiptVersion !== r.version ||
      p.receivingRound !== r.receivingRound
    )
      throw packagingError('STALE');
    const line = await tx.inboundLine.findFirst({
      where: {
        id: p.inboundLineId,
        inboundShipmentId: asnId,
        warehouseId: r.warehouseId,
        tenantId: r.tenantId,
      },
      select: {
        orcaProduct: {
          select: {
            manufactureRequired: true,
            trackExpiry: true,
            trackLot: true,
            shelfLifeDays: true,
            minInboundShelfLifePct: true,
          },
        },
      },
    });
    const evidence = await tx.receiptEvidence.findFirst({
      where: {
        id: p.evidenceId,
        tenantId: r.tenantId,
        warehouseId: r.warehouseId,
        receiptId: r.id,
        receivingRecordId: null,
        receivingRound: r.receivingRound,
        uploadedByPlatformUserId: this.actor(context),
        verifiedAt: { not: null },
        deletedAt: null,
      },
    });
    if (!line || !evidence) throw packagingError('NOT_FOUND');
    if (
      !line.orcaProduct.trackLot ||
      evidence.fileSizeBytes > 4 * 1024 * 1024 ||
      (!initial && evidence.sha256 !== p.evidenceSha256) ||
      (await tx.receiptCount.count({
        where: {
          receiptId: r.id,
          inboundLineId: p.inboundLineId,
          receivingRound: r.receivingRound,
        },
      }))
    )
      throw packagingError('STALE');
    const warehouse = await tx.warehouse.findFirst({
      where: { id: r.warehouseId },
      select: { timeZone: true },
    });
    if (!warehouse) throw packagingError('NOT_FOUND');
    return {
      evidence,
      object: {
        objectKey: evidence.objectKey,
        sha256: evidence.sha256,
        fileSizeBytes: evidence.fileSizeBytes,
        contentType: this.imageType(evidence.contentType),
      } satisfies EvidenceObject,
      product: line.orcaProduct,
      timeZone: warehouse.timeZone,
    };
  }
  private project(row: {
    id: string;
    sourceRefId: string;
    status: string;
    modelVersion: string;
    confidence: Prisma.Decimal;
    proposal: unknown;
  }): PackagingProjection {
    const p = readPackagingProposal(row.proposal);
    const ready = p.state === 'READY';
    if (
      ready &&
      (!p.result ||
        ![p.result.lotText, p.result.expiryText].every(
          (v) => v === null || (typeof v === 'string' && v.length <= 100),
        ))
    )
      throw packagingError('CONFLICT');
    const confidence = Number(row.confidence);
    if (
      (ready &&
        (!row.modelVersion ||
          row.modelVersion === 'NOT_INFERRED' ||
          !Number.isFinite(confidence) ||
          confidence < 0 ||
          confidence > 1)) ||
      !['PENDING', 'ACCEPTED'].includes(row.status) ||
      (row.status === 'ACCEPTED') !== Boolean(p.accepted)
    )
      throw packagingError('CONFLICT');
    return {
      id: row.id,
      receiptId: row.sourceRefId,
      inboundLineId: p.inboundLineId,
      evidenceId: p.evidenceId,
      receiptVersion: p.receiptVersion,
      receivingRound: p.receivingRound,
      state: row.status === 'ACCEPTED' ? 'ACCEPTED' : p.state,
      model: ready ? row.modelVersion : null,
      confidence: ready ? Number(row.confidence) : null,
      lotText: p.result?.lotText ?? null,
      expiryText: p.result?.expiryText ?? null,
      reason: p.reason ?? null,
      accepted: p.accepted
        ? {
            lotCode: p.accepted.lotCode,
            manufacturedOn: p.accepted.manufacturedOn,
            expiresOn: p.accepted.expiresOn,
            requiresQuarantine: p.accepted.requiresQuarantine,
          }
        : null,
    };
  }
  private actor(context: OrcaRlsContext): string {
    if (context.actorScope !== 'PLATFORM') throw packagingError('FORBIDDEN');
    return context.platformUserId;
  }
  private scope(context: OrcaRlsContext, operation: string): void {
    if (
      context.actorScope !== 'PLATFORM' ||
      !context.platformUserId ||
      !context.warehouseId ||
      context.tenantId !== undefined ||
      context.action !== `receipt_ai.${operation}`
    )
      throw packagingError('FORBIDDEN');
  }
  private imageType(value: string): 'image/jpeg' | 'image/png' | 'image/webp' {
    if (
      value !== 'image/jpeg' &&
      value !== 'image/png' &&
      value !== 'image/webp'
    )
      throw packagingError('INVALID');
    return value;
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
        throw packagingError('CONFLICT');
      throw error;
    }
  }
}
