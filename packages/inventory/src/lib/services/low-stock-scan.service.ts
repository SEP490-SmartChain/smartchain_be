import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService, type OrcaRlsContext } from '@orca/db';

import {
  calculateDaysOfCover,
  computeSuggestedReplenishment,
} from '../domain/allocation-calculator';
import { type RunningLowItem } from '../domain/allocation-suggestion.types';
import { InventoryClock } from '../adapters/inventory-clock';
import { businessDate } from '../domain/expiry-level';
import { SalesVelocityService } from './sales-velocity.service';

const DEFAULT_TRANSIT_DAYS = 2;
const DEFAULT_BUFFER_DAYS = 5;

@Injectable()
export class LowStockScanService {
  private readonly logger = new Logger(LowStockScanService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
    private readonly velocityService: SalesVelocityService,
  ) {}

  /**
   * Retrieves running-low items for a specific tenant across all warehouses (SS-1008, SS-1009).
   */
  async getRunningLowItems(
    tenantId: string,
    context?: OrcaRlsContext,
  ): Promise<RunningLowItem[]> {
    const rls = context ?? {
      actorScope: 'SYSTEM',
      systemJob: 'low_stock_query',
      action: 'inventory.read',
      tenantId,
    };

    return this.db.withOrcaContext(rls, async (tx) => {
      // 1. Fetch tenant notification settings
      const setting = await tx.inventoryNotificationSetting.findFirst({
        where: { tenantId },
        orderBy: { updatedAt: 'desc' },
      });

      const transitDays = setting?.transitDays ?? DEFAULT_TRANSIT_DAYS;
      const bufferDays = setting?.bufferDays ?? DEFAULT_BUFFER_DAYS;
      const thresholdDays = transitDays + bufferDays;

      // 2. Fetch active products for this seller
      const products = await tx.product.findMany({
        where: { tenantId, status: 'ACTIVE' },
        select: { id: true, sku: true, name: true },
        orderBy: { sku: 'asc' },
      });

      // 3. Fetch active warehouses
      const warehouses = await tx.warehouse.findMany({
        where: {
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          deletedAt: null,
        },
        select: { id: true, code: true, name: true, region: true },
        orderBy: { code: 'asc' },
      });

      const runningLow: RunningLowItem[] = [];

      for (const product of products) {
        // Compute velocity for this product
        const velocitySummary =
          await this.velocityService.computeProductVelocity(
            tenantId,
            product.id,
            context,
          );

        for (const warehouse of warehouses) {
          // Get sellable on-hand stock for this SKU in this warehouse
          const stockRows = await tx.inventoryStock.findMany({
            where: {
              tenantId,
              productId: product.id,
              warehouseId: warehouse.id,
              stockState: 'SELLABLE',
            },
            select: { availableQty: true },
          });

          const availableStock = stockRows.reduce(
            (sum, row) => sum + row.availableQty,
            0,
          );

          const whVelocity =
            velocitySummary.warehouses.find(
              (w) => w.warehouseId === warehouse.id,
            )?.dailyVelocity ?? 0;

          const daysOfStockLeft = calculateDaysOfCover(
            availableStock,
            whVelocity,
          );

          // Condition: days of stock left < transit_days + buffer_days (BR-56)
          // Also flag if stock is zero and there is sales velocity
          if (
            (whVelocity > 0 && daysOfStockLeft < thresholdDays) ||
            (availableStock === 0 && whVelocity > 0)
          ) {
            const suggestedReplenishmentQty = computeSuggestedReplenishment({
              availableStock,
              dailyVelocity: whVelocity,
              thresholdDays,
            });

            const urgencyLevel =
              daysOfStockLeft <= transitDays
                ? 'CRITICAL'
                : daysOfStockLeft <= thresholdDays
                  ? 'WARNING'
                  : 'HEALTHY';

            runningLow.push({
              productId: product.id,
              sku: product.sku,
              productName: product.name,
              warehouseId: warehouse.id,
              warehouseCode: warehouse.code,
              warehouseName: warehouse.name,
              region: warehouse.region,
              availableStock,
              dailyVelocity: whVelocity,
              daysOfStockLeft,
              thresholdDays,
              transitDays,
              bufferDays,
              suggestedReplenishmentQty,
              urgencyLevel,
            });
          }
        }
      }

      // Sort by days of stock left ascending (most critical first)
      runningLow.sort((a, b) => a.daysOfStockLeft - b.daysOfStockLeft);
      return runningLow;
    });
  }

  /**
   * Scans inventory for low-stock items and emits consolidated `stock.low` event per BR-56.
   * "Consolidate to at most one low-stock notification per seller per day."
   */
  async sweepSellerLowStock(
    tenantId: string,
  ): Promise<{ emitted: boolean; totalItems: number }> {
    return this.db.withSystemJobContext(
      'low_stock_sweeper',
      'inventory.read',
      async (tx) => {
        const setting = await tx.inventoryNotificationSetting.findFirst({
          where: { tenantId },
          orderBy: { updatedAt: 'desc' },
        });

        // If low stock alerts are explicitly disabled by the seller, skip
        if (setting && setting.lowStockEnabled === false) {
          return { emitted: false, totalItems: 0 };
        }

        const now = this.clock.now();
        const date = businessDate(now);
        const dedupKey = `low_stock:${tenantId}:${date}`;

        // Check if an alert was already consolidated and recorded today for this seller
        const existingAlert = await tx.inventoryAlert.findUnique({
          where: {
            tenantId_dedupKey: {
              tenantId,
              dedupKey,
            },
          },
        });

        if (existingAlert) {
          return { emitted: false, totalItems: 0 };
        }

        const items = await this.getRunningLowItems(tenantId);
        if (items.length === 0) {
          return { emitted: false, totalItems: 0 };
        }

        const primaryItem = items[0]!;
        const alertId = randomUUID();

        // 1. Record alert in `inventory_alerts` table
        await tx.inventoryAlert.create({
          data: {
            id: alertId,
            tenantId,
            warehouseId: primaryItem.warehouseId,
            productId: primaryItem.productId,
            topic: 'stock.low',
            businessDate: new Date(date),
            dedupKey,
            payload: {
              alertId,
              businessDate: date,
              level: 'LOW_STOCK',
              totalItems: items.length,
              items: items.map((i) => ({
                productId: i.productId,
                sku: i.sku,
                warehouseId: i.warehouseId,
                warehouseCode: i.warehouseCode,
                availableStock: i.availableStock,
                dailyVelocity: i.dailyVelocity,
                daysOfStockLeft: i.daysOfStockLeft,
                suggestedReplenishmentQty: i.suggestedReplenishmentQty,
                urgencyLevel: i.urgencyLevel,
              })),
            },
          },
        });

        // 2. Emit `stock.low` event to `outbox_events` table (BR-56, InventoryAlertEventV1 format)
        await tx.outboxEvent.create({
          data: {
            id: alertId,
            tenantId,
            warehouseId: primaryItem.warehouseId,
            ownerScope: 'TENANT',
            aggregateType: 'inventory_stock',
            aggregateId: primaryItem.productId,
            type: 'stock.low',
            schemaVersion: 1,
            payload: {
              eventId: alertId,
              eventType: 'stock.low',
              schemaVersion: 1,
              occurredAt: now.toISOString(),
              recordedAt: now.toISOString(),
              ownerScope: 'TENANT',
              tenantId,
              warehouseId: primaryItem.warehouseId,
              payload: {
                alertId,
                productId: primaryItem.productId,
                lotId: null,
                businessDate: date,
                level: 'LOW_STOCK',
                remainingDays: Math.floor(primaryItem.daysOfStockLeft),
                availableQty: primaryItem.availableStock,
              },
            },
          },
        });

        return { emitted: true, totalItems: items.length };
      },
      { tenantId },
    );
  }
}
