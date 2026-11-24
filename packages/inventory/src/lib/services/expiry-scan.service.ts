import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';

import { InventoryClock } from '../adapters/inventory-clock';
import { businessDate, expiryLevel } from '../domain/expiry-level';
import { inventoryError } from '../domain/inventory-operation.errors';

export const EXPIRY_SCAN_QUEUE = 'q.expiry.scan';
@Injectable()
export class ExpiryScanService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  async sweep(): Promise<{ scanned: number; alerts: number }> {
    let cursor: string | undefined;
    let scanned = 0,
      alerts = 0;
    for (;;) {
      const lots = await this.db.withSystemJobContext(
        'expiry_scan',
        'lot.read',
        (tx) =>
          tx.productLot.findMany({
            where: cursor ? { id: { gt: cursor } } : {},
            select: { id: true, tenantId: true },
            orderBy: { id: 'asc' },
            take: 100,
          }),
      );
      if (!lots.length) break;
      for (const lot of lots) {
        alerts += await this.scanLot(lot.id, lot.tenantId);
        scanned++;
        cursor = lot.id;
      }
    }
    return { scanned, alerts };
  }
  async scanLot(lotId: string, tenantId: string): Promise<number> {
    const count = await this.db.withSystemJobContext(
      'expiry_scan',
      'lot.update',
      async (tx) => {
        const [principal] = await tx.$queryRaw<
          { role: string }[]
        >`SELECT current_user AS role`;
        if (principal?.role !== 'orca_worker_app')
          throw inventoryError(
            'FORBIDDEN',
            'Expiry requires the restricted worker connection.',
          );
        await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
        // Bins first, matching reserve/consume and capacity triggers; no physical quantity is changed.
        await tx.$queryRaw`SELECT b.id FROM bin_locations b JOIN inventory_stocks s ON s.bin_id=b.id WHERE s.lot_id=${lotId}::uuid AND s.tenant_id=${tenantId}::uuid ORDER BY b.id FOR UPDATE OF b`;
        await tx.$queryRaw`SELECT id FROM inventory_stocks WHERE lot_id=${lotId}::uuid AND tenant_id=${tenantId}::uuid ORDER BY id FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM product_lots WHERE id=${lotId}::uuid AND tenant_id=${tenantId}::uuid FOR UPDATE`;
        const lot = await tx.productLot.findFirst({
          where: { id: lotId, tenantId },
          include: {
            orcaProduct: {
              select: {
                trackExpiry: true,
                minOutboundDays: true,
                nearExpiryDays: true,
              },
            },
          },
        });
        if (!lot) return 0;
        const now = this.clock.now(),
          date = businessDate(now);
        const result = expiryLevel({
          currentStatus: lot.status,
          trackExpiry: lot.orcaProduct.trackExpiry,
          expiresOn: lot.expiresOn?.toISOString().slice(0, 10) ?? null,
          businessDate: date,
          minOutboundDays: lot.orcaProduct.minOutboundDays,
          warningDays: lot.orcaProduct.nearExpiryDays,
        });
        if (result.status !== lot.status)
          await tx.productLot.update({
            where: { id: lot.id },
            data: { status: result.status, version: { increment: 1 } },
          });
        const stocks = await tx.inventoryStock.findMany({
          where: { tenantId, lotId, onHandQty: { gt: 0 } },
          orderBy: { id: 'asc' },
        });
        if (result.isBlocked && stocks.length)
          await tx.$executeRaw(Prisma.sql`UPDATE inventory_reservations SET reallocation_required_at=${now},version=version+1,updated_at=${now}
        WHERE tenant_id=${tenantId}::uuid AND stock_id IN (${Prisma.join(stocks.map((s) => Prisma.sql`${s.id}::uuid`))})
        AND status IN ('ACTIVE','PICK_ASSIGNED') AND qty>consumed_qty AND reallocation_required_at IS NULL`);
        if (
          !lot.orcaProduct.trackExpiry ||
          ['QUARANTINE', 'RECALLED'].includes(lot.status)
        )
          return 0;
        let count = 0;
        for (const warehouseId of [
          ...new Set(stocks.map((s) => s.warehouseId)),
        ]) {
          const settings = await tx.inventoryNotificationSetting.findMany({
            where: { tenantId, scopeKey: { in: ['seller', warehouseId] } },
          });
          const sellerSetting = settings.find((s) => s.warehouseId === null);
          const setting =
            settings.find((s) => s.warehouseId === warehouseId) ??
            sellerSetting;
          if (setting && !setting.expiryEnabled) continue;
          const window = setting?.warningDays ?? lot.orcaProduct.nearExpiryDays;
          if (
            !result.isBlocked &&
            (result.remainingDays === null || result.remainingDays > window)
          )
            continue;
          const alertLevel = result.isBlocked ? result.status : 'NEAR_EXPIRY';
          const id = randomUUID(),
            dedupKey = `${warehouseId}:${lot.id}:${alertLevel}:${date}`;
          const availableQty = result.isBlocked
            ? 0
            : stocks
                .filter(
                  (s) =>
                    s.warehouseId === warehouseId &&
                    s.stockState === 'SELLABLE',
                )
                .reduce((n, s) => n + s.availableQty, 0);
          const payload = {
            alertId: id,
            productId: lot.productId,
            lotId: lot.id,
            businessDate: date,
            level: alertLevel,
            remainingDays: result.remainingDays,
            availableQty,
          };
          const inserted = await tx.inventoryAlert.createMany({
            data: [
              {
                id,
                tenantId,
                warehouseId,
                productId: lot.productId,
                lotId: lot.id,
                topic: 'lot.near_expiry',
                businessDate: new Date(date),
                dedupKey,
                payload,
              },
            ],
            skipDuplicates: true,
          });
          if (!inserted.count) continue;
          await tx.outboxEvent.createMany({
            data: [
              {
                id,
                tenantId,
                warehouseId,
                ownerScope: 'TENANT',
                aggregateType: 'product_lot',
                aggregateId: lot.id,
                type: 'lot.near_expiry',
                schemaVersion: 1,
                payload: {
                  eventId: id,
                  eventType: 'lot.near_expiry',
                  schemaVersion: 1,
                  occurredAt: now.toISOString(),
                  recordedAt: now.toISOString(),
                  ownerScope: 'TENANT',
                  tenantId,
                  warehouseId,
                  payload,
                },
              },
            ],
          });
          if (sellerSetting)
            for (const channel of sellerSetting.channels) {
              const recipient =
                channel === 'EMAIL'
                  ? sellerSetting.emailRecipient
                  : channel === 'ZALO'
                    ? sellerSetting.zaloRecipient
                    : null;
              if (!recipient) continue;
              await tx.$executeRaw`INSERT INTO inventory_notification_digests(id,tenant_id,business_date,channel,recipient,payload)
                VALUES(${randomUUID()}::uuid,${tenantId}::uuid,${new Date(date)}::date,${channel},${recipient},
                  jsonb_build_object('businessDate',${date},'alerts',jsonb_build_array(${JSON.stringify(payload)}::jsonb)))
                ON CONFLICT(tenant_id,business_date,channel) DO UPDATE
                SET payload=jsonb_set(inventory_notification_digests.payload,'{alerts}',
                  COALESCE(inventory_notification_digests.payload->'alerts','[]'::jsonb)||EXCLUDED.payload->'alerts',true)
                WHERE inventory_notification_digests.status='PENDING'`;
            }
          count++;
        }
        return count;
      },
      { jobId: lotId, tenantId },
    );
    if (count > 0) {
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
    }
    return count;
  }
}
