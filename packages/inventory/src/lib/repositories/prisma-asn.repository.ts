import { createHash, randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { InboundShipmentStatus, Prisma } from '@prisma/client';

import { type OrcaRlsContext, PrismaService } from '@orca/db';

import { asnError } from '../domain/asn.errors';
import type {
  AsnListFilter,
  AsnPage,
  AsnSubmitCheck,
  AsnSummary,
  AsnWarehouseOptionPage,
  AsnWarehouseStorageCapacity,
  CancelAsnInput,
  CreateAsnInput,
  UpdateAsnInput,
} from '../domain/asn.types';
import { AsnRepository } from '../domain/asn.types';
import {
  assertWarehouseInAsnScope,
  readSellerAsnWarehouseScope,
} from './asn-warehouse-scope';

const asnInclude = {
  orcaInboundReceipts: {
    select: {
      id: true,
      receivingRound: true,
      reviews: {
        orderBy: { receiptVersion: 'desc' as const },
        take: 1,
        select: { decision: true },
      },
      discrepancies: { select: { id: true, receivingRound: true } },
    },
  },
  orcaInboundLineInboundShipmentId: {
    orderBy: { lineNo: 'asc' as const },
    include: {
      orcaProduct: { select: { sku: true, name: true } },
      orcaReceivingRecordInboundLineId: {
        select: {
          receiptId: true,
          countId: true,
          orcaCount: { select: { receivingRound: true } },
          receivedQty: true,
          acceptedQty: true,
          quarantinedQty: true,
          rejectedQty: true,
        },
      },
    },
  },
} satisfies Prisma.InboundShipmentInclude;
type AsnRow = Prisma.InboundShipmentGetPayload<{ include: typeof asnInclude }>;
const editable = InboundShipmentStatus.DRAFT;
function like(value: string) {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}
function normalizeLines(lines: CreateAsnInput['lines']) {
  if (!lines.length || lines.length > 100)
    throw asnError('INVALID_LINE', 'Supply between 1 and 100 ASN lines.');
  const seen = new Set<number>();
  return lines.map((line, index) => {
    const lineNo = line.lineNo ?? index + 1;
    if (
      seen.has(lineNo) ||
      !Number.isInteger(lineNo) ||
      lineNo < 1 ||
      lineNo > 2147483647 ||
      !Number.isInteger(line.declaredQty) ||
      line.declaredQty < 1 ||
      line.declaredQty > 1000000
    ) {
      throw asnError(
        'INVALID_LINE',
        'ASN line numbers must be unique and quantities must be positive integers.',
      );
    }
    seen.add(lineNo);
    return {
      ...line,
      lineNo,
      declaredExpiryOn: line.declaredExpiryOn
        ? new Date(`${line.declaredExpiryOn}T00:00:00.000Z`)
        : null,
    };
  });
}

@Injectable()
export class PrismaAsnRepository extends AsnRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override warehouseStorageCapacity(
    warehouseId: string,
    context: OrcaRlsContext,
  ): Promise<AsnWarehouseStorageCapacity | null> {
    if (context.actorScope !== 'TENANT' || context.action !== 'asn.create') {
      return Promise.resolve(null);
    }
    this.seller(context);
    return this.db.withOrcaContext(context, async (tx) => {
      const scope = await readSellerAsnWarehouseScope(tx);
      assertWarehouseInAsnScope(scope, warehouseId);
      const [capacity] = await tx.$queryRaw<AsnWarehouseStorageCapacity[]>`
        SELECT "warehouseId", "availableVolumeM3"
        FROM public.orca_asn_warehouse_storage_capacity(${warehouseId}::uuid)
      `;
      return capacity ?? null;
    });
  }

  override submitCheck(
    id: string,
    context: OrcaRlsContext,
  ): Promise<AsnSubmitCheck> {
    this.seller(context);
    return this.db.withOrcaContext(context, async (tx) => {
      const quota = await this.readWarehouseQuota(tx, id);
      const scope = await readSellerAsnWarehouseScope(tx);
      assertWarehouseInAsnScope(scope, quota.warehouseId);
      const [capacity] = await tx.$queryRaw<AsnWarehouseStorageCapacity[]>`
        SELECT "warehouseId", "availableVolumeM3"
        FROM public.orca_asn_warehouse_storage_capacity(${quota.warehouseId}::uuid)
      `;
      const availableVolumeM3 = capacity?.availableVolumeM3 ?? null;
      return {
        ...quota,
        availableVolumeM3,
        volumeFits:
          quota.declaredVolumeM3 === null || availableVolumeM3 === null
            ? null
            : new Prisma.Decimal(quota.declaredVolumeM3).lte(availableVolumeM3),
      };
    });
  }

  override async warehouseOptions(
    filter: AsnListFilter,
    context: OrcaRlsContext,
  ): Promise<AsnWarehouseOptionPage> {
    this.seller(context);
    return this.db.withOrcaContext(context, async (tx) => {
      const scope = await readSellerAsnWarehouseScope(tx);
      const rows = await tx.warehouse.findMany({
        where: {
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          deletedAt: null,
          ...(scope.mode === 'SELECTED'
            ? { id: { in: [...scope.warehouseIds] } }
            : {}),
          ...(filter.cursor ? { id: { gt: filter.cursor } } : {}),
          ...(filter.search
            ? {
                OR: [
                  {
                    code: {
                      contains: like(filter.search),
                      mode: 'insensitive',
                    },
                  },
                  {
                    name: {
                      contains: like(filter.search),
                      mode: 'insensitive',
                    },
                  },
                ],
              }
            : {}),
        },
        select: {
          id: true,
          code: true,
          name: true,
        },
        orderBy: { id: 'asc' },
        take: filter.limit + 1,
      });
      const hasNext = rows.length > filter.limit;
      const items = rows.slice(0, filter.limit);
      return {
        items,
        pagination: {
          limit: filter.limit,
          hasNext,
          nextCursor: hasNext ? (items.at(-1)?.id ?? null) : null,
        },
      };
    });
  }

  override async skuOptions(filter: AsnListFilter, context: OrcaRlsContext) {
    const tenantId = this.seller(context);
    return this.db.withOrcaContext(context, async (tx) => {
      const rows = await tx.product.findMany({
        where: {
          tenantId,
          deletedAt: null,
          isActive: true,
          weightG: { gt: 0 },
          lengthCm: { gt: 0 },
          widthCm: { gt: 0 },
          heightCm: { gt: 0 },
          ...(filter.cursor ? { id: { gt: filter.cursor } } : {}),
          ...(filter.search
            ? {
                OR: [
                  {
                    sku: { contains: like(filter.search), mode: 'insensitive' },
                  },
                  {
                    name: {
                      contains: like(filter.search),
                      mode: 'insensitive',
                    },
                  },
                ],
              }
            : {}),
        },
        select: {
          id: true,
          sku: true,
          name: true,
          trackLot: true,
          trackExpiry: true,
        },
        orderBy: { id: 'asc' },
        take: filter.limit + 1,
      });
      const hasNext = rows.length > filter.limit;
      const items = rows.slice(0, filter.limit);
      return {
        items,
        pagination: {
          limit: filter.limit,
          hasNext,
          nextCursor: hasNext ? (items.at(-1)?.id ?? null) : null,
        },
      };
    });
  }

  override async list(
    filter: AsnListFilter,
    context: OrcaRlsContext,
  ): Promise<AsnPage> {
    const cartonLabel =
      context.actorScope === 'PLATFORM' &&
      filter.search &&
      /^ASN-.+-C\d{4}$/i.test(filter.search)
        ? filter.search.toUpperCase()
        : null;
    return this.db.withOrcaContext(context, async (tx) => {
      let cursorWhere: Prisma.InboundShipmentWhereInput = {};
      if (filter.cursor) {
        const anchor = await tx.inboundShipment.findFirst({
          where: { id: filter.cursor, AND: [this.scope(context)] },
          select: { id: true, updatedAt: true },
        });
        if (!anchor) {
          return {
            items: [],
            pagination: {
              limit: filter.limit,
              hasNext: false,
              nextCursor: null,
            },
          };
        }
        cursorWhere = {
          OR: [
            { updatedAt: { lt: anchor.updatedAt } },
            { updatedAt: anchor.updatedAt, id: { lt: anchor.id } },
          ],
        };
      }
      const rows = await tx.inboundShipment.findMany({
        where: {
          AND: [this.scope(context), cursorWhere],
          ...(filter.warehouseId ? { warehouseId: filter.warehouseId } : {}),
          ...(filter.status
            ? { status: filter.status }
            : context.actorScope === 'PLATFORM'
              ? { status: { not: editable } }
              : {}),
          ...(cartonLabel
            ? { cartonLabelRefs: { array_contains: [cartonLabel] } }
            : filter.search
              ? {
                  OR: [
                    {
                      asnCode: {
                        contains: like(filter.search),
                        mode: 'insensitive',
                      },
                    },
                    {
                      externalReference: {
                        contains: like(filter.search),
                        mode: 'insensitive',
                      },
                    },
                    ...(context.actorScope === 'PLATFORM'
                      ? [
                          {
                            orcaInboundLineInboundShipmentId: {
                              some: {
                                orcaProduct: {
                                  OR: [
                                    {
                                      sku: {
                                        equals: filter.search,
                                        mode: 'insensitive' as const,
                                      },
                                    },
                                    { barcode: { equals: filter.search } },
                                  ],
                                },
                              },
                            },
                          },
                        ]
                      : []),
                  ],
                }
              : {}),
        },
        include: asnInclude,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: filter.limit + 1,
      });
      const hasNext = rows.length > filter.limit;
      const items = rows
        .slice(0, filter.limit)
        .map((row) => mapAsn(row, context.actorScope === 'PLATFORM'));
      return {
        items,
        pagination: {
          limit: filter.limit,
          hasNext,
          nextCursor: hasNext ? (items.at(-1)?.id ?? null) : null,
        },
      };
    });
  }

  override async get(
    id: string,
    context: OrcaRlsContext,
  ): Promise<AsnSummary | null> {
    return this.db.withOrcaContext(context, async (tx) => {
      const row = await tx.inboundShipment.findFirst({
        where: { id, ...this.scope(context) },
        include: asnInclude,
      });
      return row ? mapAsn(row, context.actorScope === 'PLATFORM') : null;
    });
  }

  override async create(
    input: CreateAsnInput,
    context: OrcaRlsContext,
  ): Promise<AsnSummary> {
    const tenantId = this.seller(context);
    const lines = normalizeLines(input.lines);
    const sellerUserId = context.sellerUserId;
    if (!sellerUserId)
      throw asnError('INVALID_STATE', 'A seller user is required.');
    this.cartons(input.cartonCount);
    return this.db.withOrcaContext(context, async (tx) => {
      const payloadHash = createHash('sha256')
        .update(
          JSON.stringify({
            warehouseId: input.warehouseId,
            cartonCount: input.cartonCount,
            externalReference: input.externalReference?.trim() ?? '',
            expectedArrivalAt: input.expectedArrivalAt?.toISOString() ?? null,
            lines: lines.map((line) => ({
              productId: line.productId,
              lineNo: line.lineNo,
              declaredQty: line.declaredQty,
              declaredLotCode: line.declaredLotCode ?? null,
              declaredExpiryOn: line.declaredExpiryOn?.toISOString() ?? null,
            })),
          }),
        )
        .digest('hex');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:asn:${input.operationKey.toLowerCase()}`},0))`;
      const replay = await tx.inboundShipment.findFirst({
        where: { tenantId, creationOperationKey: input.operationKey },
        include: asnInclude,
      });
      if (replay) {
        if (replay.creationPayloadHash !== payloadHash)
          throw asnError(
            'DUPLICATE',
            'This operation key was already used for different draft data.',
          );
        return mapAsn(replay);
      }
      await this.assertIntake(
        tx,
        tenantId,
        input.warehouseId,
        input.expectedArrivalAt,
      );
      await this.assertProducts(tx, tenantId, lines);
      const row = await tx.inboundShipment.create({
        data: {
          tenantId,
          creationOperationKey: input.operationKey,
          creationPayloadHash: payloadHash,
          warehouseId: input.warehouseId,
          asnCode: `ASN-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomUUID().replaceAll('-', '').toUpperCase()}`,
          externalReference: input.externalReference?.trim(),
          expectedArrivalAt: input.expectedArrivalAt,
          cartonCount: input.cartonCount,
          status: editable,
          cartonLabelRefs: [],
          createdByUserId: sellerUserId,
          orcaInboundLineInboundShipmentId: { create: lines },
        },
        include: asnInclude,
      });
      await this.audit(tx, row, context, 'created');
      return mapAsn(row);
    });
  }

  override async update(
    id: string,
    input: UpdateAsnInput,
    context: OrcaRlsContext,
  ): Promise<AsnSummary> {
    const tenantId = this.seller(context);
    const lines =
      input.lines === undefined ? undefined : normalizeLines(input.lines);
    if (input.cartonCount !== undefined) this.cartons(input.cartonCount);
    return this.db.withOrcaContext(context, async (tx) => {
      const current = await this.lock(tx, id, tenantId);
      if (current.status !== editable)
        throw asnError('INVALID_STATE', 'Only a draft ASN can be edited.');
      this.version(current, input.version);
      if (input.expectedArrivalAt !== undefined)
        await this.assertIntake(
          tx,
          tenantId,
          current.warehouseId,
          input.expectedArrivalAt,
        );
      if (lines) await this.assertProducts(tx, tenantId, lines);
      const row = await tx.inboundShipment.update({
        where: { id },
        data: {
          externalReference: input.externalReference?.trim(),
          expectedArrivalAt: input.expectedArrivalAt,
          cartonCount: input.cartonCount,
          version: { increment: 1 },
          ...(lines
            ? {
                orcaInboundLineInboundShipmentId: {
                  deleteMany: {},
                  create: lines,
                },
              }
            : {}),
        },
        include: asnInclude,
      });
      await this.audit(tx, row, context, 'updated');
      return mapAsn(row);
    });
  }

  override async submit(
    id: string,
    version: number,
    context: OrcaRlsContext,
  ): Promise<AsnSummary> {
    const tenantId = this.seller(context);
    return this.db.withOrcaContext(context, async (tx) => {
      const current = await this.lock(tx, id, tenantId);
      if (
        current.submittedVersion === version &&
        current.status !== 'CANCELLED'
      )
        return mapAsn(current);
      if (current.status !== editable)
        throw asnError('INVALID_STATE', 'Only a draft ASN can be submitted.');
      this.version(current, version);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`asn-warehouse-quota:${tenantId}`}, 0))`;
      await this.assertIntake(
        tx,
        tenantId,
        current.warehouseId,
        current.expectedArrivalAt,
      );
      const lines = current.orcaInboundLineInboundShipmentId;
      if (!lines.length)
        throw asnError(
          'INVALID_LINE',
          'An ASN must contain at least one line.',
        );
      await this.assertProducts(tx, tenantId, lines);
      const {
        warehouseAllowance,
        occupiedWarehouseCount,
        projectedWarehouseCount,
      } = await this.readWarehouseQuota(tx, id);
      if (projectedWarehouseCount > warehouseAllowance) {
        throw asnError(
          'WAREHOUSE_LIMIT_EXCEEDED',
          'The requested warehouse would exceed the current service plan allowance.',
          {
            warehouseAllowance,
            occupiedWarehouseCount,
            projectedWarehouseCount,
          },
        );
      }
      const cartonLabelRefs = Array.from(
        { length: current.cartonCount },
        (_, index) =>
          `${current.asnCode}-C${String(index + 1).padStart(4, '0')}`,
      );
      const row = await tx.inboundShipment.update({
        where: { id },
        data: {
          status: 'SUBMITTED',
          submittedVersion: version,
          submittedAt: new Date(),
          cartonLabelRefs,
          version: { increment: 1 },
        },
        include: asnInclude,
      });
      await this.audit(tx, row, context, 'submitted');
      return mapAsn(row);
    });
  }

  override async cancel(
    id: string,
    input: CancelAsnInput,
    context: OrcaRlsContext,
  ): Promise<AsnSummary> {
    const tenantId = this.seller(context);
    const reason = input.reason.trim();
    if (!reason || reason.length > 500)
      throw asnError(
        'INVALID_LINE',
        'A cancellation reason of up to 500 characters is required.',
      );
    return this.db.withOrcaContext(context, async (tx) => {
      const current = await this.lock(tx, id, tenantId);
      if (
        current.status === 'CANCELLED' &&
        current.version === input.version + 1 &&
        current.cancellationReason === reason
      )
        return mapAsn(current);
      if (
        (current.status !== 'DRAFT' && current.status !== 'SUBMITTED') ||
        current.arrivedAt !== null
      )
        throw asnError(
          'INVALID_STATE',
          'An ASN cannot be cancelled after arrival.',
        );
      this.version(current, input.version);
      const row = await tx.inboundShipment.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancellationReason: reason,
          version: { increment: 1 },
        },
        include: asnInclude,
      });
      await this.audit(tx, row, context, 'cancelled');
      return mapAsn(row);
    });
  }

  private seller(context: OrcaRlsContext): string {
    if (
      context.actorScope !== 'TENANT' ||
      !context.tenantId ||
      !context.sellerUserId
    )
      throw asnError(
        'INVALID_STATE',
        'Only a seller workspace can change an ASN.',
      );
    return context.tenantId;
  }
  private scope(context: OrcaRlsContext): Prisma.InboundShipmentWhereInput {
    if (context.actorScope === 'TENANT')
      return { tenantId: this.seller(context) };
    if (!context.warehouseId)
      throw asnError('INVALID_STATE', 'Select an assigned warehouse.');
    return { warehouseId: context.warehouseId, status: { not: editable } };
  }
  private cartons(count: number) {
    if (!Number.isInteger(count) || count < 1 || count > 1000)
      throw asnError(
        'INVALID_LINE',
        'Carton count must be between 1 and 1000.',
      );
  }
  private version(row: AsnRow, version: number) {
    if (row.version !== version)
      throw asnError('VERSION_CONFLICT', 'ASN changed since it was loaded.');
  }
  private async lock(
    tx: Prisma.TransactionClient,
    id: string,
    tenantId: string,
  ): Promise<AsnRow> {
    // Serializes edit/submit/cancel and the subsequent receiving check-in on the same ASN.
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM inbound_shipments WHERE id=${id}::uuid AND tenant_id=${tenantId}::uuid FOR UPDATE`;
    if (!rows.length) throw asnError('NOT_FOUND', 'ASN was not found.');
    return tx.inboundShipment.findUniqueOrThrow({
      where: { id },
      include: asnInclude,
    });
  }
  private async readWarehouseQuota(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<Omit<AsnSubmitCheck, 'availableVolumeM3' | 'volumeFits'>> {
    type QuotaRow = Omit<
      AsnSubmitCheck,
      'availableVolumeM3' | 'volumeFits' | 'warehouseAllowance'
    > & {
      warehouseAllowance: number | null;
    };
    const [quota] = await tx.$queryRaw<QuotaRow[]>`
      SELECT * FROM public.orca_asn_warehouse_quota(${id}::uuid)
    `;
    if (!quota) throw asnError('NOT_FOUND', 'ASN draft was not found.');
    if (quota.warehouseAllowance === null)
      throw asnError(
        'WAREHOUSE_QUOTA_UNAVAILABLE',
        'No warehouse allowance is available for the current service plan.',
      );
    return { ...quota, warehouseAllowance: quota.warehouseAllowance };
  }

  private async assertIntake(
    tx: Prisma.TransactionClient,
    tenantId: string,
    warehouseId: string,
    expectedArrivalAt?: Date | null,
  ) {
    // Keep service suspension/closure from racing a newly accepted intake.
    await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR SHARE`;
    const seller = await tx.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true, serviceStatus: true, deletedAt: true },
    });
    if (!seller || seller.status !== 'ACTIVE' || seller.deletedAt)
      throw asnError(
        'INVALID_STATE',
        'This seller cannot start inbound intake.',
      );
    if (seller.serviceStatus !== 'ACTIVE')
      throw asnError(
        'SERVICE_NOT_ACTIVE',
        'Activate seller service before creating or submitting a new ASN.',
      );
    const scope = await readSellerAsnWarehouseScope(tx);
    assertWarehouseInAsnScope(scope, warehouseId);
    const warehouse = await tx.warehouse.findFirst({
      where: {
        id: warehouseId,
        ownershipScope: 'PLATFORM',
        status: 'ACTIVE',
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!warehouse)
      throw asnError('INVALID_LINE', 'Select an active ORCA warehouse.');
    const [calendar] = await tx.$queryRaw<{ available: boolean }[]>`
      SELECT public.orca_asn_intake_available(${warehouseId}::uuid, ${expectedArrivalAt ?? null}::timestamptz) AS available`;
    if (!calendar?.available)
      throw asnError(
        'WAREHOUSE_UNAVAILABLE',
        'Choose an available warehouse arrival date and time.',
      );
  }
  private async assertProducts(
    tx: Prisma.TransactionClient,
    tenantId: string,
    lines: ReadonlyArray<{ productId: string }>,
  ) {
    const ids = [...new Set(lines.map((line) => line.productId))];
    const products = await tx.product.findMany({
      where: {
        tenantId,
        id: { in: ids },
        deletedAt: null,
        isActive: true,
        weightG: { gt: 0 },
        lengthCm: { gt: 0 },
        widthCm: { gt: 0 },
        heightCm: { gt: 0 },
      },
      select: { id: true },
    });
    if (products.length !== ids.length)
      throw asnError(
        'INVALID_LINE',
        'Every line must reference an active seller SKU with complete dimensions.',
      );
  }
  private async audit(
    tx: Prisma.TransactionClient,
    row: AsnRow,
    context: OrcaRlsContext,
    action: string,
  ) {
    await tx.outboxEvent.createMany({
      data: [
        {
          tenantId: row.tenantId,
          ownerScope: 'TENANT',
          warehouseId: row.warehouseId,
          aggregateType: 'asn',
          aggregateId: row.id,
          type: `asn.${action}`,
          payload: {
            version: 1,
            asnId: row.id,
            actorUserId: context.sellerUserId,
            revision: row.version,
            status: row.status,
          },
        },
      ],
    });
  }
}

function mapAsn(row: AsnRow, includeWarehouseState = false): AsnSummary {
  return {
    id: row.id,
    tenantId: row.tenantId,
    warehouseId: row.warehouseId,
    asnCode: row.asnCode,
    externalReference: row.externalReference,
    status: row.status,
    expectedArrivalAt: row.expectedArrivalAt,
    arrivedAt: row.arrivedAt,
    submittedAt: row.submittedAt,
    cartonCount: row.cartonCount,
    cancellationReason: row.cancellationReason,
    cancelledAt: row.cancelledAt,
    cartonLabelRefs: Array.isArray(row.cartonLabelRefs)
      ? row.cartonLabelRefs.filter(
          (value): value is string => typeof value === 'string',
        )
      : [],
    receiptIds: row.orcaInboundReceipts.map((receipt) => receipt.id),
    ...(includeWarehouseState
      ? {
          reinspectionRequired:
            ['RECEIVING', 'DISCREPANCY'].includes(row.status) &&
            row.orcaInboundReceipts.some(
              (receipt) => receipt.reviews[0]?.decision === 'RETURN',
            ),
        }
      : {}),
    discrepancyIds: row.orcaInboundReceipts.flatMap((receipt) =>
      receipt.discrepancies
        .filter(
          (discrepancy) =>
            discrepancy.receivingRound === receipt.receivingRound,
        )
        .map((discrepancy) => discrepancy.id),
    ),
    createdByUserId: row.createdByUserId,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lines: row.orcaInboundLineInboundShipmentId.map((line) => {
      const records = line.orcaReceivingRecordInboundLineId.filter(
        (record) =>
          record.countId === null ||
          (record.orcaCount !== null &&
            record.orcaCount.receivingRound ===
              row.orcaInboundReceipts.find(
                (receipt) => receipt.id === record.receiptId,
              )?.receivingRound),
      );
      return {
        id: line.id,
        lineNo: line.lineNo,
        productId: line.productId,
        sku: line.orcaProduct.sku,
        productName: line.orcaProduct.name,
        declaredQty: line.declaredQty,
        declaredLotCode: line.declaredLotCode,
        declaredExpiryOn: line.declaredExpiryOn,
        receivedQty: records.reduce((sum, r) => sum + r.receivedQty, 0),
        acceptedQty: records.reduce((sum, r) => sum + r.acceptedQty, 0),
        quarantinedQty: records.reduce((sum, r) => sum + r.quarantinedQty, 0),
        rejectedQty: records.reduce((sum, r) => sum + r.rejectedQty, 0),
      };
    }),
  };
}
