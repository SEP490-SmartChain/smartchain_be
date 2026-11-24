import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';
import {
  calculateDaysOfCover,
  computeSuggestedReplenishment,
} from '../domain/allocation-calculator';
import type { RunningLowItem } from '../domain/allocation-suggestion.types';
import { InventoryClock } from '../adapters/inventory-clock';
import { businessDate } from '../domain/expiry-level';
import { SalesVelocityService } from './sales-velocity.service';
import {
  eligibleStock,
  replenishmentSettings,
  warehouseNotificationSetting,
} from './replenishment-stock';

@Injectable()
export class LowStockScanService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
    private readonly velocityService: SalesVelocityService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  async getRunningLowItems(
    tenantId: string,
    context: OrcaRlsContext,
  ): Promise<RunningLowItem[]> {
    return this.db.withOrcaContext(context, (tx) =>
      this.items(tx, tenantId, false),
    );
  }
  private async items(
    tx: Prisma.TransactionClient,
    tenantId: string,
    persist: boolean,
  ): Promise<RunningLowItem[]> {
    const settings = await replenishmentSettings(tx, tenantId);
    const products = await tx.product.findMany({
      where: { tenantId, isActive: true, deletedAt: null },
      select: { id: true, sku: true, name: true },
      orderBy: { id: 'asc' },
    });
    const result: RunningLowItem[] = [];
    for (const product of products) {
      const velocity = await this.velocityService.computeInTransaction(
        tx,
        tenantId,
        product.id,
      );
      if (persist) await this.velocityService.storeBaseline(tx, velocity);
      const stock = await eligibleStock(
        tx,
        tenantId,
        product.id,
        this.clock.now(),
      );
      for (const warehouse of velocity.warehouses) {
        const setting = warehouseNotificationSetting(
          settings,
          warehouse.warehouseId,
        );
        const transitDays = setting?.transitDays ?? 0,
          bufferDays = setting?.bufferDays ?? 5;
        if (setting?.lowStockEnabled === false || warehouse.dailyVelocity <= 0)
          continue;
        const availableStock = stock.get(warehouse.warehouseId) ?? 0;
        const thresholdDays = transitDays + bufferDays;
        const daysOfStockLeft = calculateDaysOfCover(
          availableStock,
          warehouse.dailyVelocity,
        );
        if (daysOfStockLeft >= thresholdDays) continue;
        result.push({
          productId: product.id,
          sku: product.sku,
          productName: product.name,
          warehouseId: warehouse.warehouseId,
          warehouseCode: warehouse.warehouseCode,
          warehouseName: warehouse.warehouseName,
          region: warehouse.region,
          availableStock,
          dailyVelocity: warehouse.dailyVelocity,
          daysOfStockLeft,
          thresholdDays,
          transitDays,
          bufferDays,
          suggestedReplenishmentQty: computeSuggestedReplenishment({
            availableStock,
            dailyVelocity: warehouse.dailyVelocity,
            thresholdDays,
          }),
          urgencyLevel: daysOfStockLeft <= transitDays ? 'CRITICAL' : 'WARNING',
        });
      }
    }
    return result.sort(
      (a, b) =>
        a.daysOfStockLeft - b.daysOfStockLeft ||
        a.productId.localeCompare(b.productId),
    );
  }
  async sweep(): Promise<{ scanned: number; alerts: number }> {
    let cursor: string | undefined;
    let scanned = 0,
      alerts = 0;
    for (;;) {
      const sellers = await this.db.withSystemJobContext(
        'replenishment_discovery',
        'inventory.read',
        (tx) =>
          tx.$queryRaw<{ tenantId: string }[]>(
            Prisma.sql`SELECT * FROM orca_replenishment_sellers(${cursor ?? null}::uuid)`,
          ),
      );
      if (!sellers.length) break;
      for (const seller of sellers) {
        const result = await this.sweepSellerLowStock(seller.tenantId);
        scanned++;
        if (result.emitted) alerts++;
        cursor = seller.tenantId;
      }
    }
    if (alerts > 0) {
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
    }
    return { scanned, alerts };
  }
  async sweepSellerLowStock(
    tenantId: string,
  ): Promise<{ emitted: boolean; totalItems: number }> {
    const result = await this.db.withSystemJobContext(
      'replenishment_scan',
      'inventory.read',
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'replenishment:' + tenantId},0))`;
        const now = this.clock.now(),
          date = businessDate(now),
          dedupKey = `low_stock:${tenantId}:${date}`;
        const existing = await tx.inventoryAlert.findUnique({
          where: { tenantId_dedupKey: { tenantId, dedupKey } },
        });
        if (existing) return { emitted: false, totalItems: 0 };
        const items = await this.items(tx, tenantId, true),
          primary = items[0];
        if (!primary) return { emitted: false, totalItems: 0 };
        const id = randomUUID();
        const payload = {
          alertId: id,
          productId: primary.productId,
          lotId: null,
          businessDate: date,
          level: 'LOW_STOCK',
          remainingDays: Math.floor(primary.daysOfStockLeft),
          availableQty: primary.availableStock,
        };
        // One seller/day aggregate retains every SKU/warehouse. Fanout V1 carries the primary alert;
        // the existing source-backed digest carries the complete consolidated evidence.
        const evidence = {
          ...payload,
          totalItems: items.length,
          items: items.map((i) => ({ ...i })),
        };
        await tx.inventoryAlert.createMany({
          data: {
            id,
            tenantId,
            warehouseId: primary.warehouseId,
            productId: primary.productId,
            topic: 'stock.low',
            businessDate: new Date(date),
            dedupKey,
            payload: evidence,
          },
        });
        await tx.outboxEvent.createMany({
          data: {
            id,
            tenantId,
            warehouseId: primary.warehouseId,
            ownerScope: 'TENANT',
            aggregateType: 'inventory_stock',
            aggregateId: primary.productId,
            type: 'stock.low',
            schemaVersion: 1,
            payload: {
              eventId: id,
              eventType: 'stock.low',
              schemaVersion: 1,
              occurredAt: now.toISOString(),
              recordedAt: now.toISOString(),
              ownerScope: 'TENANT',
              tenantId,
              warehouseId: primary.warehouseId,
              payload,
            },
          },
        });
        const sellerSetting = await tx.inventoryNotificationSetting.findFirst({
          where: { tenantId, scopeKey: 'seller' },
          select: { channels: true, emailRecipient: true, zaloRecipient: true },
        });
        for (const channel of sellerSetting?.channels ?? []) {
          const recipient =
            channel === 'EMAIL'
              ? sellerSetting?.emailRecipient
              : channel === 'ZALO'
                ? sellerSetting?.zaloRecipient
                : null;
          if (!recipient) continue;
          await tx.$executeRaw`INSERT INTO inventory_notification_digests(id,tenant_id,business_date,channel,recipient,payload)
          VALUES(${randomUUID()}::uuid,${tenantId}::uuid,${new Date(date)}::date,${channel},${recipient},
          jsonb_build_object('businessDate',${date},'alerts',jsonb_build_array(${JSON.stringify(evidence)}::jsonb)))
          ON CONFLICT(tenant_id,business_date,channel) DO UPDATE SET payload=jsonb_set(inventory_notification_digests.payload,'{alerts}',
          COALESCE(inventory_notification_digests.payload->'alerts','[]'::jsonb)||(EXCLUDED.payload->'alerts'),true)
          WHERE inventory_notification_digests.status='PENDING'`;
        }
        return { emitted: true, totalItems: items.length };
      },
      { tenantId },
    );
    if (result.emitted) {
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
    }
    return result;
  }
}
