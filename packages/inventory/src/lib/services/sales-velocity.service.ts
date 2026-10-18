import { Injectable, Logger } from '@nestjs/common';
import { PrismaService, type OrcaRlsContext } from '@orca/db';

import {
  computeWarehouseShares,
  type WarehouseVelocityInput,
} from '../domain/allocation-calculator';
import {
  MODEL_VERSION_30D_BASELINE,
  type SkuSalesVelocitySummary,
  type WarehouseSalesVelocity,
} from '../domain/allocation-suggestion.types';
import { inventoryError } from '../domain/inventory-operation.errors';

const COMPLETED_FULFILLMENT_STATUSES = [
  'PICKED',
  'PACKED',
  'PACKED_AWAITING_LABEL',
  'LABEL_VERIFYING',
  'LABEL_CREATED',
  'DISPATCHED',
  'HANDED_OVER',
] as const;

@Injectable()
export class SalesVelocityService {
  private readonly logger = new Logger(SalesVelocityService.name);

  constructor(private readonly db: PrismaService) {}

  /**
   * Computes the 30-day sales rate for a product per warehouse and region (UC-144, BR-55).
   * Stores the baseline in the `forecasts` table with model_version = '30_DAY_VELOCITY_BASELINE'.
   */
  async computeProductVelocity(
    tenantId: string,
    productId: string,
    context?: OrcaRlsContext,
  ): Promise<SkuSalesVelocitySummary> {
    const rls = context ?? {
      actorScope: 'SYSTEM',
      systemJob: 'sales_velocity_calc',
      action: 'inventory.read',
      tenantId,
    };

    return this.db.withOrcaContext(rls, async (tx) => {
      // 1. Verify product exists
      const product = await tx.product.findUnique({
        where: { tenantId_id: { tenantId, id: productId } },
        select: { id: true, sku: true, name: true },
      });
      if (!product) {
        throw inventoryError('NOT_FOUND', 'Product not found for this seller.');
      }

      // 2. Fetch active platform warehouses
      const warehouses = await tx.warehouse.findMany({
        where: {
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          deletedAt: null,
        },
        select: {
          id: true,
          code: true,
          name: true,
          region: true,
        },
        orderBy: { code: 'asc' },
      });

      if (warehouses.length === 0) {
        throw inventoryError(
          'INVALID_STATE',
          'No active platform warehouses available.',
        );
      }

      // 3. Query sales over preceding 30 days
      const windowEnd = new Date();
      const windowStart = new Date(
        windowEnd.getTime() - 30 * 24 * 60 * 60 * 1000,
      );

      const salesItems = await tx.fulfillmentOrderItem.findMany({
        where: {
          tenantId,
          productId,
          createdAt: { gte: windowStart, lte: windowEnd },
          fulfillmentOrder: {
            status: { in: [...COMPLETED_FULFILLMENT_STATUSES] },
          },
        },
        select: {
          qty: true,
          warehouseId: true,
          fulfillmentOrder: {
            select: { warehouseId: true },
          },
        },
      });

      // Sum quantities per warehouse
      const soldByWarehouse = new Map<string, number>();
      for (const item of salesItems) {
        const whId = item.warehouseId ?? item.fulfillmentOrder.warehouseId;
        if (whId) {
          const current = soldByWarehouse.get(whId) ?? 0;
          soldByWarehouse.set(whId, current + item.qty);
        }
      }

      // 4. Compute warehouse shares & velocities using formula
      const inputs: WarehouseVelocityInput[] = warehouses.map((wh) => ({
        warehouseId: wh.id,
        warehouseCode: wh.code,
        warehouseName: wh.name,
        region: wh.region,
        total30DaySold: soldByWarehouse.get(wh.id) ?? 0,
      }));

      const { shares, hasSufficientHistory } = computeWarehouseShares(inputs);

      const warehouseResults: WarehouseSalesVelocity[] = shares.map((s) => ({
        warehouseId: s.warehouseId,
        warehouseCode: s.warehouseCode,
        warehouseName: s.warehouseName,
        region: s.region,
        total30DaySold: s.total30DaySold,
        dailyVelocity: s.dailyVelocity,
        regionalShare: Number(s.share.toFixed(4)),
        sampleSize: salesItems.length,
      }));

      const totalVelocity = Number(
        warehouseResults
          .reduce((sum, w) => sum + w.dailyVelocity, 0)
          .toFixed(2),
      );
      const total30DaySold = warehouseResults.reduce(
        (sum, w) => sum + w.total30DaySold,
        0,
      );

      // 5. Store / update in `forecasts` table under transaction (SS-1006)
      for (const w of warehouseResults) {
        const forecastValues = {
          dailyVelocity: w.dailyVelocity,
          total30DaySold: w.total30DaySold,
          regionalShare: w.regionalShare,
        };
        const evaluationBasis = {
          windowDays: 30,
          sampleSize: salesItems.length,
          computedAt: windowEnd.toISOString(),
          hasSufficientHistory,
          region: w.region,
        };

        const existing = await tx.forecast.findFirst({
          where: {
            tenantId,
            productId,
            warehouseId: w.warehouseId,
            modelVersion: MODEL_VERSION_30D_BASELINE,
          },
          select: { id: true },
          orderBy: { createdAt: 'desc' },
        });

        if (existing) {
          await tx.forecast.update({
            where: { id: existing.id },
            data: {
              windowStart,
              windowEnd,
              horizonDays: 30,
              sampleSize: salesItems.length,
              forecastValues,
              evaluationBasis,
            },
          });
        } else {
          await tx.forecast.create({
            data: {
              tenantId,
              productId,
              warehouseId: w.warehouseId,
              windowStart,
              windowEnd,
              horizonDays: 30,
              modelVersion: MODEL_VERSION_30D_BASELINE,
              sampleSize: salesItems.length,
              forecastValues,
              evaluationBasis,
            },
          });
        }
      }

      return {
        tenantId,
        productId,
        sku: product.sku,
        productName: product.name,
        windowStart,
        windowEnd,
        horizonDays: 30,
        totalVelocity,
        total30DaySold,
        warehouses: warehouseResults,
        hasSufficientHistory,
        modelVersion: MODEL_VERSION_30D_BASELINE,
      };
    });
  }

  /**
   * Retrieves the stored forecast for a specific product and warehouse if available.
   */
  async getStoredForecast(
    tenantId: string,
    productId: string,
    warehouseId: string,
    context?: OrcaRlsContext,
  ) {
    const rls = context ?? {
      actorScope: 'SYSTEM',
      systemJob: 'sales_velocity_query',
      action: 'inventory.read',
      tenantId,
    };
    return this.db.withOrcaContext(rls, (tx) =>
      tx.forecast.findFirst({
        where: {
          tenantId,
          productId,
          warehouseId,
          modelVersion: MODEL_VERSION_30D_BASELINE,
        },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }
}
