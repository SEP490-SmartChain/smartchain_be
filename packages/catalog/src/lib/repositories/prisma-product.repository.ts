import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import { diffProductSync } from '../domain/product-sync';
import type {
  Product,
  ProductOutstandingWork,
  ProductDeactivationResult,
  ProductListFilter,
  ProductPage,
  ProductSyncItem,
  ProductSyncItemResult,
  ProductSyncSnapshot,
  ProductUpdate,
  ProductUpdateResult,
  CreateProductInput,
  ProductCreateResult,
  ProductLotConfiguration,
} from '../domain/product.types';
import type { DeactivateProductDto } from '../dto/deactivate-product.dto';
import { productModifiedConcurrently } from '../domain/product.errors';
import { ProductRepository } from './product.repository';

type ProductRecord = Prisma.ProductGetPayload<Record<string, never>>;

const SYNC_SNAPSHOT_SELECT = {
  id: true,
  sku: true,
  name: true,
  weightG: true,
  lengthCm: true,
  widthCm: true,
  heightCm: true,
  declaredValue: true,
  isActive: true,
  isFragile: true,
  containsLiquid: true,
  containsBattery: true,
  isMagnetic: true,
  isDangerousGoods: true,
  dangerousGoodsCode: true,
} as const satisfies Prisma.ProductSelect;

type SyncSnapshotRecord = Prisma.ProductGetPayload<{
  select: typeof SYNC_SNAPSHOT_SELECT;
}>;

/** So sánh theo code unit để mọi instance API khoá dòng theo cùng một thứ tự. */
function compareSku(left: ProductSyncItem, right: ProductSyncItem): number {
  if (left.sku === right.sku) return 0;
  return left.sku < right.sku ? -1 : 1;
}

function syncOutcomeMissing(sku: string): ApplicationError {
  return new ApplicationError({
    category: 'UNEXPECTED',
    code: 'INTERNAL.UNEXPECTED_ERROR',
    message: `SKU ${sku} was neither inserted nor found during catalog sync.`,
  });
}

/**
 * `updated_at` là TIMESTAMPTZ(6) còn `Date` của JS chỉ giữ tới millisecond, nên
 * dòng được ghi bởi SQL `now()` có thể lệch phần micro giây. So sánh theo cửa
 * sổ 1 ms để token optimistic concurrency khớp đúng giá trị client đã đọc.
 */
const UPDATED_AT_PRECISION_MS = 1;

@Injectable()
export class PrismaProductRepository extends ProductRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override orderOptions(
    context: OrcaDatabaseContext,
  ): Promise<readonly { sku: string; name: string }[]> {
    return this.db.withOrcaActor(context, async (tx) => {
      const [actor] = await tx.$queryRaw<
        { allowed: boolean }[]
      >`SELECT public.orca_has_seller_role(ARRAY['SELLER_OWNER']::text[]) AS allowed`;
      if (context.actorScope !== 'TENANT' || !actor?.allowed)
        throw new ApplicationError({
          category: 'AUTHORIZATION',
          code: 'AUTH.FORBIDDEN',
          message: 'Seller owner access is required.',
          messageKey: 'common.forbidden',
        });
      return tx.product.findMany({
        where: { tenantId: context.tenantId, deletedAt: null, isActive: true },
        select: { sku: true, name: true },
        orderBy: { sku: 'asc' },
        take: 5000,
      });
    });
  }

  override resolveSkus(
    context: OrcaDatabaseContext,
    skus: readonly string[],
  ): Promise<readonly { id: string; sku: string }[]> {
    return this.db.withOrcaActor(context, async (tx) => {
      const [actor] = await tx.$queryRaw<{ allowed: boolean }[]>`
        SELECT public.orca_has_seller_role(ARRAY['SELLER_OWNER']::text[]) AS allowed`;
      if (context.actorScope !== 'TENANT' || !actor?.allowed) {
        throw new ApplicationError({
          category: 'AUTHORIZATION',
          code: 'AUTH.RESOURCE_NOT_FOUND',
          message: 'The catalog is unavailable in this seller scope.',
        });
      }
      return tx.product.findMany({
        where: {
          tenantId: context.tenantId,
          sku: { in: [...skus] },
          deletedAt: null,
        },
        select: { id: true, sku: true },
      });
    });
  }

  override async outstanding(
    context: OrcaDatabaseContext,
    id: string,
  ): Promise<ProductOutstandingWork | null> {
    return this.db.withOrcaActor(context, async (tx) => {
      const product = await tx.product.findFirst({
        where: { id, tenantId: context.tenantId, deletedAt: null },
        select: { id: true },
      });
      if (!product) return null;
      const [work] = await tx.$queryRaw<
        ProductOutstandingWork[]
      >`SELECT * FROM orca_product_outstanding(${id}::uuid)`;
      return work ?? { stockUnits: 0, openOrders: 0 };
    });
  }

  override async deactivate(
    context: OrcaDatabaseContext,
    id: string,
    dto: DeactivateProductDto,
  ): Promise<ProductDeactivationResult | null> {
    return this.db.withOrcaActor(context, async (tx) => {
      await tx.$queryRaw`SELECT id FROM products WHERE id=${id}::uuid AND tenant_id=${context.tenantId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      const product = await tx.product.findFirst({
        where: { id, tenantId: context.tenantId, deletedAt: null },
      });
      if (!product) return null;
      const [work] = await tx.$queryRaw<
        ProductOutstandingWork[]
      >`SELECT * FROM orca_product_outstanding(${id}::uuid)`;
      const outstanding = work ?? { stockUnits: 0, openOrders: 0 };
      if (!product.isActive)
        return { product: this.toProduct(product), outstanding };
      if (
        Math.abs(
          product.updatedAt.getTime() - dto.expectedUpdatedAt.getTime(),
        ) >= UPDATED_AT_PRECISION_MS
      )
        throw productModifiedConcurrently(id);
      const [time] = await tx.$queryRaw<
        { now: Date }[]
      >`SELECT CURRENT_TIMESTAMP AS now`;
      if (!time) throw new Error('Transaction timestamp unavailable');
      const record = await tx.product.update({
        where: { id },
        data: {
          isActive: false,
          deactivationReason: dto.reason,
          deactivatedByUserId:
            context.actorScope === 'TENANT' ? context.sellerUserId : null,
          deactivatedAt: time.now,
          version: { increment: 1 },
        },
      });
      return { product: this.toProduct(record), outstanding };
    });
  }

  override async list(
    tenantId: string,
    filter: ProductListFilter,
  ): Promise<ProductPage> {
    return this.db.withTenant(tenantId, async (tx) => {
      const records = await tx.product.findMany({
        where: {
          tenantId,
          deletedAt: null,
          ...(filter.isActive === undefined
            ? {}
            : { isActive: filter.isActive }),
          ...(filter.search === undefined || filter.search.length === 0
            ? {}
            : {
                OR: [
                  { sku: { contains: filter.search, mode: 'insensitive' } },
                  { name: { contains: filter.search, mode: 'insensitive' } },
                ],
              }),
        },
        orderBy: { id: 'asc' },
        ...(filter.cursor === undefined
          ? {}
          : { cursor: { id: filter.cursor }, skip: 1 }),
        take: filter.limit + 1,
      });
      const hasNext = records.length > filter.limit;
      const page = records.slice(0, filter.limit);

      return {
        items: page.map((record) => this.toProduct(record)),
        pagination: {
          limit: filter.limit,
          hasNext,
          nextCursor: hasNext ? (page.at(-1)?.id ?? null) : null,
        },
      };
    });
  }

  override async create(
    tenantId: string,
    input: CreateProductInput,
  ): Promise<ProductCreateResult> {
    return this.db.withTenant(tenantId, async (tx) => {
      const created = await tx.product.createManyAndReturn({
        data: [
          {
            ...this.toCreateInput(tenantId, input),
            barcode: input.barcode,
            declaredCostVnd: input.declaredCostVnd,
            trackLot: input.trackLot,
            trackExpiry: input.trackExpiry,
            manufactureRequired: input.manufactureRequired ?? false,
            shelfLifeDays: input.shelfLifeDays,
            minInboundShelfLifePct: input.minInboundShelfLifePct,
            minOutboundDays: input.minOutboundDays,
            nearExpiryDays: input.nearExpiryDays,
          },
        ],
        skipDuplicates: true,
      });
      const inserted = created[0];
      if (inserted)
        return { status: 'CREATED', product: this.toProduct(inserted) };
      const existing = await tx.product.findFirst({
        where: { tenantId, sku: input.sku, deletedAt: null },
      });
      if (!existing) throw syncOutcomeMissing(input.sku);
      const matches =
        diffProductSync(this.toSnapshot(existing), input) === null &&
        existing.name === input.name &&
        existing.weightG === input.weightG &&
        existing.lengthCm.equals(input.lengthCm) &&
        existing.widthCm.equals(input.widthCm) &&
        existing.heightCm.equals(input.heightCm) &&
        existing.declaredValue.equals(input.declaredValue) &&
        existing.isActive === (input.isActive ?? true) &&
        existing.trackLot === input.trackLot &&
        existing.trackExpiry === input.trackExpiry &&
        existing.manufactureRequired === (input.manufactureRequired ?? false) &&
        existing.shelfLifeDays === input.shelfLifeDays &&
        existing.minInboundShelfLifePct.equals(input.minInboundShelfLifePct) &&
        existing.minOutboundDays === input.minOutboundDays &&
        existing.nearExpiryDays === input.nearExpiryDays &&
        existing.barcode === (input.barcode ?? null) &&
        (existing.declaredCostVnd?.toString() ?? null) ===
          (input.declaredCostVnd ?? null);
      return {
        status: matches ? 'UNCHANGED' : 'DUPLICATE',
        product: this.toProduct(existing),
      };
    });
  }

  override async configure(
    tenantId: string,
    id: string,
    expectedUpdatedAt: Date,
    configuration: ProductLotConfiguration,
  ): Promise<ProductUpdateResult> {
    return this.db.withTenant(tenantId, async (tx) => {
      const time = expectedUpdatedAt.getTime();
      const { count } = await tx.product.updateMany({
        where: {
          id,
          tenantId,
          deletedAt: null,
          updatedAt: {
            gte: new Date(time),
            lt: new Date(time + UPDATED_AT_PRECISION_MS),
          },
        },
        data: { ...configuration, version: { increment: 1 } },
      });
      const product = await tx.product.findFirst({
        where: { id, tenantId, deletedAt: null },
      });
      if (!product) return { status: 'NOT_FOUND' };
      return count === 0
        ? { status: 'STALE' }
        : { status: 'UPDATED', product: this.toProduct(product) };
    });
  }

  override async update(
    tenantId: string,
    update: ProductUpdate,
  ): Promise<ProductUpdateResult> {
    return this.db.withTenant(tenantId, async (tx) => {
      if (!update.changes.isActive) {
        const current = await tx.product.findFirst({
          where: { id: update.id, tenantId, deletedAt: null },
          select: { isActive: true },
        });
        if (current?.isActive)
          throw new ApplicationError({
            category: 'CONFLICT',
            code: 'CATALOG.DEACTIVATION_REQUIRED',
            message:
              'Review outstanding work and provide a reason through the SKU deactivation action.',
            messageKey: 'catalog.deactivationRequired',
          });
      }
      const expectedAt = update.expectedUpdatedAt.getTime();
      const { count } = await tx.product.updateMany({
        where: {
          id: update.id,
          tenantId,
          deletedAt: null,
          updatedAt: {
            gte: new Date(expectedAt),
            lt: new Date(expectedAt + UPDATED_AT_PRECISION_MS),
          },
        },
        data: update.changes,
      });
      const record = await tx.product.findFirst({
        where: { id: update.id, tenantId, deletedAt: null },
      });

      if (record === null) return { status: 'NOT_FOUND' };
      if (count === 0) return { status: 'STALE' };
      return { status: 'UPDATED', product: this.toProduct(record) };
    });
  }

  /**
   * Bước 1 chèn mọi SKU bằng `ON CONFLICT DO NOTHING` (Prisma `skipDuplicates`
   * không chỉ định conflict target nên áp cả unique index một phần
   * `(tenant_id, sku) WHERE deleted_at IS NULL`). Nếu một lô khác vừa chèn cùng
   * SKU, câu lệnh chờ lô đó commit rồi bỏ qua — không bao giờ tạo dòng thứ hai.
   * Bước 2 đọc các SKU đã tồn tại và chỉ ghi những thuộc tính thực sự đổi.
   * SKU đã xoá mềm không bị trùng unique index nên được tạo dòng mới (db.md).
   */
  override async syncBatch(
    tenantId: string,
    items: readonly ProductSyncItem[],
  ): Promise<readonly ProductSyncItemResult[]> {
    const ordered = [...items].sort(compareSku);
    const outcomes = await this.db.withTenant(tenantId, async (tx) => {
      const results = new Map<string, ProductSyncItemResult>();
      const created = await tx.product.createManyAndReturn({
        data: ordered.map((item) => this.toCreateInput(tenantId, item)),
        skipDuplicates: true,
        select: { id: true, sku: true },
      });
      for (const { id, sku } of created)
        results.set(sku, { sku, id, status: 'CREATED' });

      const pending = ordered.filter((item) => !results.has(item.sku));
      if (pending.length === 0) return results;
      const existing = await tx.product.findMany({
        where: {
          tenantId,
          deletedAt: null,
          sku: { in: pending.map((item) => item.sku) },
        },
        select: SYNC_SNAPSHOT_SELECT,
      });
      const bySku = new Map(
        existing.map((record) => [record.sku, this.toSnapshot(record)]),
      );
      for (const item of pending) {
        const current = bySku.get(item.sku);
        if (current === undefined) throw syncOutcomeMissing(item.sku);
        const changes = diffProductSync(current, item);
        if (changes !== null)
          await tx.product.updateMany({
            where: { id: current.id, tenantId, deletedAt: null },
            data: changes,
          });
        results.set(item.sku, {
          sku: item.sku,
          id: current.id,
          status: changes === null ? 'UNCHANGED' : 'UPDATED',
        });
      }
      return results;
    });

    return items.map((item) => {
      const outcome = outcomes.get(item.sku);
      if (outcome === undefined) throw syncOutcomeMissing(item.sku);
      return outcome;
    });
  }

  private toCreateInput(
    tenantId: string,
    item: ProductSyncItem,
  ): Prisma.ProductCreateManyInput {
    return {
      tenantId,
      sku: item.sku,
      name: item.name,
      weightG: item.weightG,
      lengthCm: item.lengthCm,
      widthCm: item.widthCm,
      heightCm: item.heightCm,
      declaredValue: item.declaredValue,
      isActive: item.isActive,
      isFragile: item.isFragile,
      containsLiquid: item.containsLiquid,
      containsBattery: item.containsBattery,
      isMagnetic: item.isMagnetic,
      isDangerousGoods: item.isDangerousGoods,
      dangerousGoodsCode: item.dangerousGoodsCode,
    };
  }

  private toSnapshot(record: SyncSnapshotRecord): ProductSyncSnapshot {
    return {
      ...record,
      lengthCm: record.lengthCm.toFixed(2),
      widthCm: record.widthCm.toFixed(2),
      heightCm: record.heightCm.toFixed(2),
      declaredValue: record.declaredValue.toFixed(2),
    };
  }

  private toProduct(record: ProductRecord): Product {
    return {
      id: record.id,
      sku: record.sku,
      name: record.name,
      weightG: record.weightG,
      lengthCm: record.lengthCm.toString(),
      widthCm: record.widthCm.toString(),
      heightCm: record.heightCm.toString(),
      declaredValue: record.declaredValue.toString(),
      barcode: record.barcode,
      declaredCostVnd: record.declaredCostVnd?.toString() ?? null,
      isActive: record.isActive,
      trackLot: record.trackLot,
      trackExpiry: record.trackExpiry,
      manufactureRequired: record.manufactureRequired,
      shelfLifeDays: record.shelfLifeDays,
      minInboundShelfLifePct: record.minInboundShelfLifePct?.toString(),
      minOutboundDays: record.minOutboundDays,
      nearExpiryDays: record.nearExpiryDays,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
