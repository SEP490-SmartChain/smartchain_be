import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import { diffProductSync } from '../domain/product-sync';
import type {
  Product,
  ProductListFilter,
  ProductPage,
  ProductSyncItem,
  ProductSyncItemResult,
  ProductSyncSnapshot,
  ProductUpdate,
  ProductUpdateResult,
} from '../domain/product.types';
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

  override async update(
    tenantId: string,
    update: ProductUpdate,
  ): Promise<ProductUpdateResult> {
    return this.db.withTenant(tenantId, async (tx) => {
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
      isActive: record.isActive,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
