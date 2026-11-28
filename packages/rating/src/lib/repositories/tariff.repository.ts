import { Injectable } from '@nestjs/common';
import { Prisma, type CarrierRateCard } from '@prisma/client';

import {
  PrismaService,
  type OrcaPlatformRlsContext,
  type OrcaSystemRlsContext,
} from '@orca/db';

import { parsePolicy, ratingError } from '../domain/freight';
import type { TariffListDto } from '../dto/tariff.dto';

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
  constructor(private readonly db: PrismaService) {}

  async freightMarkup(context: OrcaPlatformRlsContext) {
    return this.db.withOrcaContext(context, async (tx) => {
      const [row] = await tx.$queryRaw<
        { setting: { markupVnd: string; version: number } }[]
      >`
        SELECT public.orca_freight_markup() AS setting
      `;
      if (!row) throw ratingError('MARKUP_NOT_FOUND');
      return row.setting;
    });
  }

  async saveFreightMarkup(
    context: OrcaPlatformRlsContext,
    expectedVersion: number,
    markupVnd: string,
  ) {
    return this.db.withOrcaContext(context, async (tx) => {
      const [row] = await tx.$queryRaw<
        { setting: { markupVnd: string; version: number } | null }[]
      >`
        SELECT public.orca_save_freight_markup(${expectedVersion}::integer, ${markupVnd}) AS setting
      `;
      if (!row?.setting) throw ratingError('STALE_VERSION', true);
      return row.setting;
    });
  }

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
        if (row.code === 'CARRIER_API')
          throw ratingError('SYSTEM_TARIFF_MANAGED');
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
