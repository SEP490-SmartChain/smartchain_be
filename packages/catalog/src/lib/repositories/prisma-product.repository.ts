import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService } from '@smartchain/db';

import type {
  Product,
  ProductListFilter,
  ProductPage,
} from '../domain/product.types';
import { ProductRepository } from './product.repository';

type ProductRecord = Prisma.ProductGetPayload<Record<string, never>>;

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
    };
  }
}
