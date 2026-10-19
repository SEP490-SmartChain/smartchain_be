import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { InventoryClock } from '../adapters/inventory-clock';
import { businessDate } from '../domain/expiry-level';
import {
  computeWarehouseShares,
  type WarehouseVelocityInput,
} from '../domain/allocation-calculator';
import {
  DEFAULT_REGIONAL_SHARE,
  MODEL_VERSION_30D_BASELINE,
  type SkuSalesVelocitySummary,
} from '../domain/allocation-suggestion.types';
import { inventoryError } from '../domain/inventory-operation.errors';

@Injectable()
export class SalesVelocityService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
    private readonly config: ConfigService,
  ) {}

  regionalBaseline(): Readonly<Record<string, number>> {
    return this.mapping(
      'REPLENISHMENT_REGIONAL_SHARES_JSON',
      DEFAULT_REGIONAL_SHARE,
      false,
    );
  }
  private mapping<T extends string | number>(
    key: string,
    fallback: Readonly<Record<string, T>>,
    regions: boolean,
  ): Readonly<Record<string, T>> {
    const raw = this.config.get<string>(key);
    if (!raw) return fallback;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw inventoryError(
        'INVALID_REPLENISHMENT_CONFIG',
        'Replenishment configuration is invalid.',
      );
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      Object.values(parsed).some((v) =>
        regions
          ? typeof v !== 'string' || !['NORTH', 'CENTRAL', 'SOUTH'].includes(v)
          : typeof v !== 'number' || !Number.isFinite(v) || v < 0,
      ) ||
      (!regions &&
        Object.values(parsed).reduce<number>((sum, v) => sum + Number(v), 0) <=
          0)
    )
      throw inventoryError(
        'INVALID_REPLENISHMENT_CONFIG',
        'Replenishment configuration is invalid.',
      );
    // Every value has been validated against the expected configuration kind above.
    return parsed as Readonly<Record<string, T>>;
  }
  async computeProductVelocity(
    tenantId: string,
    productId: string,
    context: OrcaRlsContext,
  ): Promise<SkuSalesVelocitySummary> {
    return this.db.withOrcaContext(context, (tx) =>
      this.computeInTransaction(tx, tenantId, productId),
    );
  }
  /** Read model: fulfilled SKU units and destination province only; no customer or money fields. */
  async computeInTransaction(
    tx: Prisma.TransactionClient,
    tenantId: string,
    productId: string,
  ): Promise<SkuSalesVelocitySummary> {
    const product = await tx.product.findFirst({
      where: { tenantId, id: productId, deletedAt: null, isActive: true },
      select: { id: true, sku: true, name: true },
    });
    if (!product)
      throw inventoryError('NOT_FOUND', 'Product not found for this seller.');
    const warehouses = await tx.warehouse.findMany({
      where: { ownershipScope: 'PLATFORM', status: 'ACTIVE', deletedAt: null },
      select: { id: true, code: true, name: true, region: true },
      orderBy: { code: 'asc' },
    });
    const windowEnd = this.clock.now(),
      windowStart = new Date(windowEnd.getTime() - 30 * 86400000);
    // Handover is the durable fulfilled milestone. Creation/pick/label retries are not sales.
    const sales = await tx.$queryRaw<
      { provinceCode: string; quantity: number; samples: number }[]
    >(Prisma.sql`
      SELECT * FROM orca_replenishment_sales(${tenantId}::uuid,${productId}::uuid,${windowStart}::timestamptz,${windowEnd}::timestamptz)`);
    const regions = this.mapping(
      'REPLENISHMENT_PROVINCE_REGIONS_JSON',
      { '01': 'NORTH', '48': 'CENTRAL', '79': 'SOUTH' },
      true,
    );
    const sold = new Map<string, number>();
    let sampleSize = 0,
      unmappedSamples = 0;
    for (const row of sales) {
      const region = regions[row.provinceCode];
      if (!region) {
        unmappedSamples += row.samples;
        continue;
      }
      sold.set(region, (sold.get(region) ?? 0) + row.quantity);
      sampleSize += row.samples;
    }
    const configuredMinimum = Number(
      this.config.get('REPLENISHMENT_MIN_SAMPLES') ?? 5,
    );
    if (!Number.isSafeInteger(configuredMinimum) || configuredMinimum < 1)
      throw inventoryError(
        'INVALID_REPLENISHMENT_CONFIG',
        'Minimum sample size must be positive.',
      );
    const hasSufficientHistory =
      sampleSize >= configuredMinimum && unmappedSamples === 0;
    const inputs: WarehouseVelocityInput[] = warehouses.map((w) => ({
      warehouseId: w.id,
      warehouseCode: w.code,
      warehouseName: w.name,
      region: w.region,
      total30DaySold:
        (sold.get(w.region) ?? 0) /
        warehouses.filter((other) => other.region === w.region).length,
    }));
    const { shares, hasSufficientHistory: effectiveHistory } =
      computeWarehouseShares(
        inputs,
        hasSufficientHistory,
        this.regionalBaseline(),
      );
    return {
      tenantId,
      productId,
      sku: product.sku,
      productName: product.name,
      windowStart,
      windowEnd,
      horizonDays: 30,
      totalVelocity: shares.reduce((s, w) => s + w.dailyVelocity, 0),
      total30DaySold: shares.reduce((s, w) => s + w.total30DaySold, 0),
      warehouses: shares.map((w) => ({
        ...w,
        regionalShare: w.share,
        sampleSize,
      })),
      hasSufficientHistory: effectiveHistory,
      modelVersion: MODEL_VERSION_30D_BASELINE,
    };
  }
  /** Only the scheduled, seller-scoped worker persists this deterministic baseline. */
  async storeBaseline(
    tx: Prisma.TransactionClient,
    summary: SkuSalesVelocitySummary,
  ): Promise<void> {
    for (const w of summary.warehouses) {
      const key = {
        tenantId: summary.tenantId,
        productId: summary.productId,
        warehouseId: w.warehouseId,
        modelVersion: MODEL_VERSION_30D_BASELINE,
      };
      const data = {
        windowStart: new Date(businessDate(summary.windowStart)),
        windowEnd: new Date(businessDate(summary.windowEnd)),
        horizonDays: 30,
        sampleSize: w.sampleSize,
        forecastValues: {
          dailyVelocity: w.dailyVelocity,
          total30DaySold: w.total30DaySold,
          regionalShare: w.regionalShare,
        },
        evaluationBasis: {
          windowStart: summary.windowStart.toISOString(),
          windowEnd: summary.windowEnd.toISOString(),
          sampleSize: w.sampleSize,
          hasSufficientHistory: summary.hasSufficientHistory,
          region: w.region,
        },
      };
      const prior = await tx.forecast.findFirst({
        where: key,
        select: { id: true },
        orderBy: { createdAt: 'desc' },
      });
      if (prior) await tx.forecast.update({ where: { id: prior.id }, data });
      else
        await tx.forecast.create({
          data: { id: randomUUID(), ...key, ...data },
        });
    }
  }
}
