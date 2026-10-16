import { Injectable } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import type { OrcaDatabaseContext } from '@orca/db';
import type { DeactivateProductDto } from '../dto/deactivate-product.dto';
import type {
  ProductOutstandingWork,
  ProductDeactivationResult,
} from '../domain/product.types';
import { ApplicationError } from '@orca/shared';

import {
  productModifiedConcurrently,
  productNotFound,
  productSyncRateLimited,
} from '../domain/product.errors';
import type {
  Product,
  ProductListFilter,
  ProductPage,
  ProductSyncItem,
  ProductSyncResult,
  ProductSyncStatus,
  ProductImportResult,
  ProductImportRow,
  ProductLotConfiguration,
} from '../domain/product.types';
import type { UpdateProductDto } from '../dto/update-product.dto';
import { ProductSyncRateLimiter } from '../ports/product-sync-rate-limiter.port';
import { ProductRepository } from '../repositories/product.repository';
import {
  CreateProductDto,
  type ConfigureProductDto,
} from '../dto/create-product.dto';

@Injectable()
export class CatalogService {
  constructor(
    private readonly products: ProductRepository,
    private readonly syncRateLimiter: ProductSyncRateLimiter,
  ) {}

  async productOutstanding(
    context: OrcaDatabaseContext,
    id: string,
  ): Promise<ProductOutstandingWork> {
    const result = await this.products.outstanding(context, id);
    if (!result) throw productNotFound(id);
    return result;
  }
  async deactivateProduct(
    context: OrcaDatabaseContext,
    id: string,
    dto: DeactivateProductDto,
  ): Promise<ProductDeactivationResult> {
    const result = await this.products.deactivate(context, id, dto);
    if (!result) throw productNotFound(id);
    return result;
  }

  async createProduct(
    tenantId: string,
    dto: CreateProductDto,
  ): Promise<Product> {
    this.validateConfiguration(dto);
    const result = await this.products.create(tenantId, dto);
    if (result.status !== 'CREATED')
      throw new ApplicationError({
        category: 'CONFLICT',
        code: 'CATALOG.SKU_ALREADY_EXISTS',
        message: 'SKU already exists in this seller catalog.',
        messageKey: 'catalog.skuAlreadyExists',
      });
    return result.product;
  }

  async configureProduct(
    tenantId: string,
    id: string,
    dto: ConfigureProductDto,
  ): Promise<Product> {
    this.validateConfiguration(dto);
    const { expectedUpdatedAt, ...configuration } = dto;
    const result = await this.products.configure(
      tenantId,
      id,
      expectedUpdatedAt,
      configuration,
    );
    if (result.status === 'NOT_FOUND') throw productNotFound(id);
    if (result.status === 'STALE') throw productModifiedConcurrently(id);
    return result.product;
  }

  async importProducts(
    tenantId: string,
    rows: readonly unknown[],
  ): Promise<ProductImportResult> {
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (
        typeof row === 'object' &&
        row !== null &&
        'sku' in row &&
        typeof row.sku === 'string'
      ) {
        const sku = row.sku.trim();
        counts.set(sku, (counts.get(sku) ?? 0) + 1);
      }
    }
    const items: ProductImportRow[] = [];
    for (const [index, row] of rows.entries()) {
      if (typeof row !== 'object' || row === null || Array.isArray(row)) {
        items.push({
          row: index + 2,
          sku: null,
          status: 'INVALID',
          fields: ['row'],
        });
        continue;
      }
      const dto = plainToInstance(CreateProductDto, row);
      const errors = await validate(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
      });
      if (
        errors.length ||
        ((dto.trackExpiry || dto.manufactureRequired) && !dto.trackLot)
      ) {
        items.push({
          row: index + 2,
          sku: typeof dto.sku === 'string' ? dto.sku : null,
          status: 'INVALID',
          fields: errors.length
            ? errors.map((error) => error.property)
            : ['trackLot'],
        });
        continue;
      }
      if ((counts.get(dto.sku) ?? 0) > 1) {
        items.push({
          row: index + 2,
          sku: dto.sku,
          status: 'DUPLICATE',
          fields: ['sku'],
        });
        continue;
      }
      const result = await this.products.create(tenantId, dto);
      items.push({
        row: index + 2,
        sku: dto.sku,
        status: result.status,
        ...(result.status === 'DUPLICATE'
          ? { fields: ['sku'] }
          : { id: result.product.id }),
      });
    }
    return {
      items,
      created: items.filter((item) => item.status === 'CREATED').length,
      unchanged: items.filter((item) => item.status === 'UNCHANGED').length,
      rejected: items.filter(
        (item) => item.status === 'INVALID' || item.status === 'DUPLICATE',
      ).length,
    };
  }

  private validateConfiguration(configuration: ProductLotConfiguration): void {
    if (
      (configuration.trackExpiry || configuration.manufactureRequired) &&
      !configuration.trackLot
    )
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'CATALOG.EXPIRY_REQUIRES_LOT',
        message: 'Expiry tracking requires lot tracking.',
        messageKey: 'catalog.expiryRequiresLot',
      });
  }

  listProducts(
    tenantId: string,
    filter: ProductListFilter,
  ): Promise<ProductPage> {
    return this.products.list(tenantId, filter);
  }

  /** Human-facing imports use seller SKU codes; core order contracts keep UUIDs. */
  orderTemplateProducts(
    context: OrcaDatabaseContext,
  ): Promise<readonly { sku: string; name: string }[]> {
    return this.products.orderOptions({ ...context, action: 'catalog.read' });
  }

  resolveOrderSkus(
    context: OrcaDatabaseContext,
    skus: readonly string[],
  ): Promise<readonly { id: string; sku: string }[]> {
    return this.products.resolveSkus(
      { ...context, action: 'catalog.read' },
      skus,
    );
  }

  /**
   * FE-23 Sync SKU Catalog: Sales Channel System upsert một lô SKU theo mã.
   * ERP là nguồn dữ liệu gốc nên ghi sau thắng, không kiểm tra `updatedAt`.
   * Hạn mức theo tenant được trừ trước transaction để ERP gọi lặp không làm nghẽn DB.
   */
  async syncProducts(
    tenantId: string,
    items: readonly ProductSyncItem[],
  ): Promise<ProductSyncResult> {
    const quota = await this.syncRateLimiter.consume(tenantId);
    if (!quota.isAllowed) {
      throw productSyncRateLimited(quota.retryAfterSeconds);
    }

    const outcomes = await this.products.syncBatch(tenantId, items);
    const count = (status: ProductSyncStatus) =>
      outcomes.filter((outcome) => outcome.status === status).length;
    return {
      created: count('CREATED'),
      updated: count('UPDATED'),
      unchanged: count('UNCHANGED'),
      items: outcomes,
    };
  }

  /**
   * SRS Report 3 §3.9.1 (FE-21): cập nhật kích thước, cân nặng, giá trị khai
   * báo và trạng thái SKU. Mã SKU bất biến. Dữ liệu mới là cơ sở cho các lần
   * tính cước nội bộ tiếp theo; hiện chưa có cache rating SKU nào cần xoá.
   */
  async updateProduct(
    tenantId: string,
    id: string,
    dto: UpdateProductDto,
  ): Promise<Product> {
    const result = await this.products.update(tenantId, {
      id,
      expectedUpdatedAt: dto.expectedUpdatedAt,
      changes: {
        ...(dto.barcode === undefined ? {} : { barcode: dto.barcode }),
        ...(dto.declaredCostVnd === undefined
          ? {}
          : { declaredCostVnd: dto.declaredCostVnd }),
        name: dto.name,
        weightG: dto.weightG,
        lengthCm: dto.lengthCm,
        widthCm: dto.widthCm,
        heightCm: dto.heightCm,
        declaredValue: dto.declaredValue,
        isActive: dto.isActive,
      },
    });

    switch (result.status) {
      case 'UPDATED':
        return result.product;
      case 'NOT_FOUND':
        throw productNotFound(id);
      case 'STALE':
        throw productModifiedConcurrently(id);
      default: {
        const unreachable: never = result;
        throw new Error(
          `Unhandled product update result: ${String(unreachable)}`,
        );
      }
    }
  }
}
