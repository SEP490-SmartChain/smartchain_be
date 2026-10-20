import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma, type CarrierRateCard } from '@prisma/client';

import {
  PrismaService,
  type OrcaPlatformRlsContext,
  type OrcaSystemRlsContext,
} from '@orca/db';
import { RatingCatalogueService } from '@orca/catalog';

import {
  money,
  parsePolicy,
  ratingError,
  validateBands,
} from '../domain/freight';
import type {
  PurchaseTariffDto,
  SellerTariffDto,
  TariffListDto,
} from '../dto/tariff.dto';

function interval(from: string, to: string | null) {
  const start = new Date(from),
    end = to ? new Date(to) : null;
  if (
    !Number.isFinite(start.getTime()) ||
    (end && (!Number.isFinite(end.getTime()) || end <= start))
  )
    throw ratingError('INVALID_EFFECTIVE_INTERVAL');
  return { start, end };
}
export function purchaseView(rows: CarrierRateCard[]) {
  const row = rows[0];
  if (!row) throw ratingError('TARIFF_NOT_FOUND');
  return {
    id: row.groupId,
    version: row.version,
    status: row.status,
    carrierId: row.carrierId,
    serviceId: row.serviceId,
    zone: row.zone,
    effectiveFrom: row.effectiveAt.toISOString(),
    effectiveTo: row.effectiveTo?.toISOString() ?? null,
    volumeTierMin: row.volumeTierMin,
    volumeTierMax: row.volumeTierMax,
    policy: parsePolicy(row.roundingPolicy),
    bands: rows.map((b) => ({
      id: b.id,
      minWeightG: b.minWeightG,
      maxWeightG: b.maxWeightG,
      includedWeightG: b.baseWeightG,
      stepWeightG: b.stepWeightG,
      basePriceVnd: b.basePrice.toFixed(0),
      stepPriceVnd: b.stepPrice.toFixed(0),
    })),
  };
}
type SellerWithLines = Prisma.SellerFreightTariffVersionGetPayload<{
  include: { lines: true };
}>;
export function sellerView(row: SellerWithLines) {
  const basis = row.referenceBasis as Record<string, Prisma.JsonValue>;
  const references = Array.isArray(basis['bands']) ? basis['bands'] : [];
  return {
    id: row.id,
    version: row.revision,
    versionNo: row.versionNo,
    status: row.status,
    code: row.code,
    effectiveFrom: row.effectiveFrom.toISOString(),
    effectiveTo: row.effectiveTo?.toISOString() ?? null,
    referenceSource: typeof basis['source'] === 'string' ? basis['source'] : '',
    bands: row.lines.map((line, index) => {
      const p = line.roundingPolicy as Record<string, Prisma.JsonValue>;
      const ref = references[index] as
        | Record<string, Prisma.JsonValue>
        | undefined;
      if (typeof p['includedWeightG'] !== 'number')
        throw ratingError('INVALID_POLICY');
      return {
        id: line.id,
        direction: line.direction,
        laneCode: line.laneCode,
        minWeightG: line.minWeightG,
        maxWeightG: line.maxWeightG,
        includedWeightG: p['includedWeightG'],
        stepWeightG: line.stepWeightG,
        basePriceVnd: line.basePriceVnd.toFixed(0),
        stepPriceVnd: line.stepPriceVnd.toFixed(0),
        policy: parsePolicy(p),
        referenceBaseVnd:
          typeof ref?.['basePriceVnd'] === 'string' ? ref['basePriceVnd'] : '',
        referenceStepVnd:
          typeof ref?.['stepPriceVnd'] === 'string' ? ref['stepPriceVnd'] : '',
      };
    }),
  };
}
@Injectable()
export class TariffRepository {
  constructor(
    private readonly db: PrismaService,
    private readonly catalogue: RatingCatalogueService,
  ) {}
  private async transact<T>(
    context: OrcaPlatformRlsContext,
    action:
      | 'tariff.create'
      | 'tariff.update'
      | 'carrier_purchase.create'
      | 'carrier_purchase.update',
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.withOrcaContext({ ...context, action }, work);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002', 'P2004'].includes(error.code)
      )
        throw ratingError('PUBLICATION_CONFLICT', true);
      throw error;
    }
  }
  private async audit(
    tx: Prisma.TransactionClient,
    context: OrcaPlatformRlsContext,
    id: string,
    type: string,
    version: number,
    before: unknown = {},
    after: unknown = { revision: version, action: type },
  ) {
    await PrismaService.applyOrcaContext(tx, {
      ...context,
      action: 'tariff.create',
    });
    // createMany avoids INSERT..RETURNING, which the outbox read policy denies for tariff.* actions.
    await tx.outboxEvent.createMany({
      data: [
        {
          ownerScope: 'PLATFORM',
          tenantId: null,
          aggregateType: 'tariff',
          aggregateId: id,
          type: 'tariff.audit',
          payload: {
            version: 1,
            actorId: context.platformUserId,
            action: type,
            tariffId: id,
            revision: version,
            before: JSON.parse(
              JSON.stringify(before),
            ) as Prisma.InputJsonObject,
            after: JSON.parse(JSON.stringify(after)) as Prisma.InputJsonObject,
          },
        },
      ],
    });
    await PrismaService.applyOrcaContext(tx, context);
  }
  async close(
    context: OrcaPlatformRlsContext,
    kind: 'purchase' | 'sell',
    id: string,
    version: number,
    expectedEnd: string | null,
    end: string,
  ) {
    const target = new Date(end);
    if (!Number.isFinite(target.getTime()) || target <= new Date())
      throw ratingError('INVALID_EFFECTIVE_INTERVAL');
    const expected = expectedEnd ? new Date(expectedEnd).toISOString() : null;
    return this.transact(
      context,
      kind === 'purchase' ? 'carrier_purchase.update' : 'tariff.update',
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}::uuid::text,0))`;
        if (kind === 'purchase') {
          const rows = await tx.carrierRateCard.findMany({
            where: { groupId: id, tenantId: null, deletedAt: null },
            orderBy: { minWeightG: 'asc' },
          });
          const view = purchaseView(rows);
          if (view.status !== 'PUBLISHED' || view.version !== version)
            throw ratingError('STALE_OR_PUBLISHED', true);
          if (view.effectiveTo === target.toISOString()) return view;
          if (
            view.effectiveTo !== expected ||
            target <= new Date(view.effectiveFrom) ||
            (view.effectiveTo && new Date(view.effectiveTo) <= new Date())
          )
            throw ratingError('STALE_OR_PUBLISHED', true);
          await tx.carrierRateCard.updateMany({
            where: {
              groupId: id,
              tenantId: null,
              status: 'PUBLISHED',
              version,
            },
            data: { effectiveTo: target },
          });
          await this.audit(tx, context, id, 'purchase.closed', version, view, {
            ...view,
            effectiveTo: target.toISOString(),
          });
          return { ...view, effectiveTo: target.toISOString() };
        }
        const row = await tx.sellerFreightTariffVersion.findFirst({
          where: { id },
          include: { lines: { orderBy: { id: 'asc' } } },
        });
        if (!row || row.status !== 'PUBLISHED' || row.revision !== version)
          throw ratingError('STALE_OR_PUBLISHED', true);
        const view = sellerView(row);
        if (view.effectiveTo === target.toISOString()) return view;
        if (
          view.effectiveTo !== expected ||
          target <= row.effectiveFrom ||
          (row.effectiveTo && row.effectiveTo <= new Date())
        )
          throw ratingError('STALE_OR_PUBLISHED', true);
        await tx.sellerFreightTariffVersion.update({
          where: { id },
          data: { effectiveTo: target },
        });
        await this.audit(tx, context, id, 'sell.closed', version, view, {
          ...view,
          effectiveTo: target.toISOString(),
        });
        return { ...view, effectiveTo: target.toISOString() };
      },
    );
  }
  async read(
    context: OrcaPlatformRlsContext,
    kind: 'purchase' | 'sell',
    id: string,
  ) {
    if (kind === 'purchase')
      return this.db.withOrcaContext(
        { ...context, action: 'carrier_purchase.read' },
        async (tx) =>
          purchaseView(
            await tx.carrierRateCard.findMany({
              where: { groupId: id, tenantId: null, deletedAt: null },
              orderBy: { minWeightG: 'asc' },
            }),
          ),
      );
    return this.db.withOrcaContext(
      { ...context, action: 'tariff.read' },
      async (tx) => {
        const row = await tx.sellerFreightTariffVersion.findFirst({
          where: { id },
          include: { lines: { orderBy: { id: 'asc' } } },
        });
        if (!row) throw ratingError('TARIFF_NOT_FOUND');
        return sellerView(row);
      },
    );
  }
  async listPurchase(context: OrcaPlatformRlsContext, query: TariffListDto) {
    return this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
      async (tx) => {
        const groups = await tx.carrierRateCard.findMany({
          where: {
            tenantId: null,
            deletedAt: null,
            ...(query.cursor ? { groupId: { gt: query.cursor } } : {}),
          },
          distinct: ['groupId'],
          select: { groupId: true },
          orderBy: { groupId: 'asc' },
          take: query.limit + 1,
        });
        const ids = groups.slice(0, query.limit).map((g) => g.groupId);
        const rows = await tx.carrierRateCard.findMany({
          where: { tenantId: null, deletedAt: null, groupId: { in: ids } },
          orderBy: { minWeightG: 'asc' },
        });
        return {
          items: ids.map((id) =>
            purchaseView(rows.filter((r) => r.groupId === id)),
          ),
          pagination: {
            limit: query.limit,
            hasNext: groups.length > query.limit,
            nextCursor:
              groups.length > query.limit ? (ids.at(-1) ?? null) : null,
          },
        };
      },
    );
  }
  async writePurchase(
    context: OrcaPlatformRlsContext,
    input: PurchaseTariffDto,
    id?: string,
    expectedVersion?: number,
  ) {
    validateBands(input.bands);
    parsePolicy(input.policy);
    if (
      input.volumeTierMax !== null &&
      input.volumeTierMax <= input.volumeTierMin
    )
      throw ratingError('INVALID_VOLUME_TIER');
    const dates = interval(input.effectiveFrom, input.effectiveTo);
    const group = id ?? randomUUID();
    const service = (await this.catalogue.services(context)).find(
      (s) => s.id === input.serviceId && s.carrierId === input.carrierId,
    );
    if (!service || service.volumetricDivisor !== input.policy.divisor)
      throw ratingError('INVALID_SERVICE_POLICY');
    if (
      !(await this.catalogue.zoneCodes(context, input.carrierId)).includes(
        input.zone,
      )
    )
      throw ratingError('INVALID_ZONE');
    return this.transact(
      context,
      id ? 'carrier_purchase.update' : 'carrier_purchase.create',
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${group}::uuid::text,0))`;
        const old = await tx.carrierRateCard.findMany({
          where: { groupId: group, tenantId: null },
        });
        if (
          id &&
          (!old.length ||
            old.some(
              (r) => r.version !== expectedVersion || r.status !== 'DRAFT',
            ))
        )
          throw ratingError('STALE_OR_PUBLISHED', true);
        if (id) {
          // Replacing draft bands performs DELETE then INSERT; RLS checks each verb.
          await PrismaService.applyOrcaContext(tx, {
            ...context,
            action: 'carrier_purchase.delete',
          });
          await tx.carrierRateCard.deleteMany({
            where: { groupId: group, tenantId: null, status: 'DRAFT' },
          });
          await PrismaService.applyOrcaContext(tx, {
            ...context,
            action: 'carrier_purchase.create',
          });
        }
        const version = id ? (expectedVersion ?? 0) + 1 : 1;
        await tx.carrierRateCard.createMany({
          data: input.bands.map((b) => ({
            groupId: group,
            tenantId: null,
            carrierId: input.carrierId,
            serviceId: input.serviceId,
            zone: input.zone,
            minWeightG: b.minWeightG,
            maxWeightG: b.maxWeightG,
            baseWeightG: b.includedWeightG,
            basePrice: b.basePriceVnd,
            stepWeightG: b.stepWeightG,
            stepPrice: b.stepPriceVnd,
            effectiveAt: dates.start,
            effectiveTo: dates.end,
            version,
            status: 'DRAFT',
            volumeTierMin: input.volumeTierMin,
            volumeTierMax: input.volumeTierMax,
            roundingPolicy: { ...input.policy },
          })),
        });
        const result = purchaseView(
          await tx.carrierRateCard.findMany({
            where: { groupId: group, tenantId: null },
            orderBy: { minWeightG: 'asc' },
          }),
        );
        await this.audit(
          tx,
          context,
          group,
          id ? 'purchase.updated' : 'purchase.created',
          version,
          { rows: old },
          result,
        );
        return result;
      },
    );
  }
  async publishPurchase(
    context: OrcaPlatformRlsContext,
    id: string,
    version: number,
  ) {
    const services = await this.catalogue.services(context);
    return this.transact(context, 'carrier_purchase.update', async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}::uuid::text,0))`;
      const rows = await tx.carrierRateCard.findMany({
        where: { groupId: id, tenantId: null, deletedAt: null },
        orderBy: { minWeightG: 'asc' },
      });
      const view = purchaseView(rows);
      if (view.status === 'PUBLISHED' && view.version === version + 1)
        return view;
      if (view.status !== 'DRAFT' || view.version !== version)
        throw ratingError('STALE_OR_PUBLISHED', true);
      validateBands(view.bands);
      const service = services.find(
        (s) => s.id === view.serviceId && s.carrierId === view.carrierId,
      );
      if (!service || service.volumetricDivisor !== view.policy.divisor)
        throw ratingError('INVALID_SERVICE_POLICY');
      const last = view.bands.at(-1);
      if (
        last?.maxWeightG !== null &&
        last !== undefined &&
        (service.maxWeightG === null || last.maxWeightG <= service.maxWeightG)
      )
        throw ratingError('BAND_GAP');
      if (view.effectiveTo && new Date(view.effectiveTo) <= new Date())
        throw ratingError('EXPIRED_TARIFF');
      await tx.carrierRateCard.updateMany({
        where: { groupId: id, tenantId: null, status: 'DRAFT', version },
        data: { status: 'PUBLISHED', version: { increment: 1 } },
      });
      await this.audit(
        tx,
        context,
        id,
        'purchase.published',
        version + 1,
        view,
        { ...view, status: 'PUBLISHED', version: version + 1 },
      );
      return { ...view, status: 'PUBLISHED' as const, version: version + 1 };
    });
  }
  async listSeller(context: OrcaPlatformRlsContext, query: TariffListDto) {
    return this.db.withOrcaContext(
      { ...context, action: 'tariff.read' },
      async (tx) => {
        const rows = await tx.sellerFreightTariffVersion.findMany({
          where: query.cursor ? { id: { gt: query.cursor } } : {},
          include: { lines: { orderBy: { id: 'asc' } } },
          orderBy: { id: 'asc' },
          take: query.limit + 1,
        });
        const items = rows.slice(0, query.limit).map(sellerView);
        return {
          items,
          pagination: {
            limit: query.limit,
            hasNext: rows.length > query.limit,
            nextCursor:
              rows.length > query.limit ? (items.at(-1)?.id ?? null) : null,
          },
        };
      },
    );
  }
  private validateSeller(input: SellerTariffDto) {
    if (!input.referenceSource.trim())
      throw ratingError('REFERENCE_BASIS_REQUIRED');
    const keys = new Set(
      input.bands.map((b) => `${b.direction}:${b.laneCode}`),
    );
    for (const key of keys)
      validateBands(
        input.bands.filter((b) => `${b.direction}:${b.laneCode}` === key),
      );
    for (const b of input.bands) {
      parsePolicy(b.policy);
      if (
        money(b.basePriceVnd).gt(money(b.referenceBaseVnd)) ||
        money(b.stepPriceVnd).gt(money(b.referenceStepVnd))
      )
        throw ratingError('SELL_PRICE_ABOVE_LIST');
    }
  }
  async writeSeller(
    context: OrcaPlatformRlsContext,
    input: SellerTariffDto,
    id?: string,
    expectedVersion?: number,
  ) {
    this.validateSeller(input);
    const dates = interval(input.effectiveFrom, input.effectiveTo);
    const tariffId = id ?? randomUUID();
    return this.transact(
      context,
      id ? 'tariff.update' : 'tariff.create',
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tariffId}::uuid::text,0))`;
        const old = id
          ? await tx.sellerFreightTariffVersion.findFirst({
              where: { id },
              include: { lines: true },
            })
          : null;
        if (
          id &&
          (!old || old.status !== 'DRAFT' || old.revision !== expectedVersion)
        )
          throw ratingError('STALE_OR_PUBLISHED', true);
        const revision = id ? (expectedVersion ?? 0) + 1 : 1;
        const bands = input.bands
          .map((b) => ({ id: randomUUID(), band: b }))
          .sort((a, b) => a.id.localeCompare(b.id));
        const data = {
          code: input.code,
          versionNo: input.versionNo,
          effectiveFrom: dates.start,
          effectiveTo: dates.end,
          revision,
          referenceBasis: {
            version: 1,
            source: input.referenceSource,
            bands: bands.map(({ band: b }) => ({
              basePriceVnd: b.referenceBaseVnd,
              stepPriceVnd: b.referenceStepVnd,
            })),
          },
        };
        if (id) {
          await PrismaService.applyOrcaContext(tx, {
            ...context,
            action: 'tariff.delete',
          });
          await tx.sellerFreightTariffLine.deleteMany({
            where: { tariffVersionId: id },
          });
          await PrismaService.applyOrcaContext(tx, {
            ...context,
            action: 'tariff.update',
          });
          await tx.sellerFreightTariffVersion.update({ where: { id }, data });
        } else
          await tx.sellerFreightTariffVersion.create({
            data: { ...data, id: tariffId, status: 'DRAFT' },
          });
        await PrismaService.applyOrcaContext(tx, {
          ...context,
          action: 'tariff.create',
        });
        await tx.sellerFreightTariffLine.createMany({
          data: bands.map(({ id: lineId, band: b }) => ({
            id: lineId,
            tariffVersionId: tariffId,
            direction: b.direction,
            laneCode: b.laneCode,
            minWeightG: b.minWeightG,
            maxWeightG: b.maxWeightG,
            basePriceVnd: b.basePriceVnd,
            stepWeightG: b.stepWeightG,
            stepPriceVnd: b.stepPriceVnd,
            roundingPolicy: { ...b.policy, includedWeightG: b.includedWeightG },
          })),
        });
        await this.audit(
          tx,
          context,
          tariffId,
          id ? 'sell.updated' : 'sell.created',
          revision,
          old ?? {},
          { input, revision, status: 'DRAFT' },
        );
        const result = await tx.sellerFreightTariffVersion.findUniqueOrThrow({
          where: { id: tariffId },
          include: { lines: { orderBy: { id: 'asc' } } },
        });
        return sellerView(result);
      },
    );
  }
  async publishSeller(
    context: OrcaPlatformRlsContext,
    id: string,
    version: number,
  ) {
    return this.transact(context, 'tariff.update', async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}::uuid::text,0))`;
      const row = await tx.sellerFreightTariffVersion.findFirst({
        where: { id },
        include: { lines: { orderBy: { id: 'asc' } } },
      });
      if (!row) throw ratingError('TARIFF_NOT_FOUND');
      if (row.status === 'PUBLISHED' && row.revision === version + 1)
        return sellerView(row);
      if (row.status !== 'DRAFT' || row.revision !== version)
        throw ratingError('STALE_OR_PUBLISHED', true);
      const view = sellerView(row);
      this.validateSeller({
        ...view,
        bands: view.bands as SellerTariffDto['bands'],
      });
      if (row.effectiveTo && row.effectiveTo <= new Date())
        throw ratingError('EXPIRED_TARIFF');
      await tx.sellerFreightTariffVersion.update({
        where: { id },
        data: { status: 'PUBLISHED', revision: { increment: 1 } },
      });
      await this.audit(tx, context, id, 'sell.published', version + 1, view, {
        ...view,
        status: 'PUBLISHED',
        version: version + 1,
      });
      return { ...view, status: 'PUBLISHED' as const, version: version + 1 };
    });
  }
  async effective(
    context: OrcaPlatformRlsContext | OrcaSystemRlsContext,
    sellerId: string,
    at: Date,
  ) {
    if (
      context.actorScope === 'SYSTEM' &&
      (context.systemJob !== 'dispatch_booking' ||
        !context.jobId ||
        !context.tenantId)
    )
      throw ratingError('INVALID_WORKER_SCOPE');
    const seller = await this.db.withOrcaContext(
      {
        ...context,
        action:
          context.actorScope === 'SYSTEM' ? 'shipment.read' : 'tariff.read',
      },
      (tx) =>
        tx.sellerFreightTariffVersion.findFirst({
          where: {
            id: sellerId,
            status: 'PUBLISHED',
            effectiveFrom: { lte: at },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
          },
          include: { lines: { orderBy: { id: 'asc' } } },
        }),
    );
    if (!seller) throw ratingError('NO_EFFECTIVE_SELL_TARIFF');
    const purchase = await this.db.withOrcaContext(
      {
        ...context,
        action:
          context.actorScope === 'SYSTEM'
            ? 'shipment.read'
            : 'carrier_purchase.read',
      },
      (tx) =>
        tx.carrierRateCard.findMany({
          where: {
            status: 'PUBLISHED',
            tenantId: null,
            deletedAt: null,
            effectiveAt: { lte: at },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
          },
          orderBy: { minWeightG: 'asc' },
        }),
    );
    const groups = [...new Set(purchase.map((p) => p.groupId))];
    return {
      seller: sellerView(seller),
      purchase: groups.map((g) =>
        purchaseView(purchase.filter((p) => p.groupId === g)),
      ),
    };
  }
}
