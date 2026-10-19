import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';

import { billingDate } from '../domain/billing-calendar';
import { commercialError } from '../domain/commercial.errors';
import { BillingClock } from './billing-clock';

interface PhysicalVolume {
  warehouse_id: string;
  product_id: string;
  qty: bigint;
  volume: Prisma.Decimal;
  basis: Prisma.InputJsonValue;
}

/** UC-121: capture physical evidence once; SS-999 prices the committed intents. */
@Injectable()
export class DailyStorageService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: BillingClock,
  ) {}

  async capture(
    tenantId: string,
  ): Promise<{ id: string; snapshotCount: number; isReplay: boolean } | null> {
    const cutoffAt = this.clock.now();
    const day = billingDate(cutoffAt);
    const date = new Date(`${day}T00:00:00Z`);
    return this.db.withSystemJobContext(
      'billing_daily',
      'finance.create',
      async (tx) => {
        const [scope] = await tx.$queryRaw<
          { allowed: boolean }[]
        >`SELECT orca_billing_cycle_scope(${tenantId}::uuid) AS allowed`;
        if (!scope?.allowed)
          throw commercialError(
            'BILLING_WORKER_REQUIRED',
            'The dedicated scoped billing worker is required.',
            'AUTHORIZATION',
          );
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'billing-cycle:' + tenantId},0))`;
        const previous = await tx.billingDailyRun.findUnique({
          where: { tenantId_businessDate: { tenantId, businessDate: date } },
        });
        if (previous)
          return {
            id: previous.id,
            snapshotCount: previous.snapshotIds.length,
            isReplay: true,
          };
        const contracts = await tx.sellerContract.findMany({
          where: {
            tenantId,
            status: { in: ['ACCEPTED', 'CONFIRMED', 'TERMINATING'] },
            effectiveFrom: { lte: date },
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: date } }],
          },
          take: 2,
        });
        if (!contracts.length) return null;
        if (contracts.length !== 1)
          throw commercialError(
            'BILLING_CONTRACT_AMBIGUOUS',
            'Reconcile overlapping contracts before capturing storage.',
          );
        const contract = contracts[0];
        if (!contract) return null;
        const rows = await tx.$queryRaw<
          PhysicalVolume[]
        >`SELECT * FROM orca_billing_stock(${tenantId}::uuid)`;
        if (rows.length > 10000)
          throw commercialError(
            'BILLING_CAPTURE_LIMIT',
            'Storage capture exceeds the reviewed batch limit.',
            'BUSINESS_RULE',
          );
        const runId = randomUUID();
        const snapshotIds: string[] = [];
        for (const row of rows) {
          if (row.qty > 2147483647n)
            throw commercialError(
              'BILLING_QUANTITY_RANGE',
              'Reconcile stock quantity before capturing storage.',
              'BUSINESS_RULE',
            );
          const id = randomUUID();
          snapshotIds.push(id);
          await tx.inventoryDailySnapshot.create({
            data: {
              id,
              tenantId,
              businessDate: date,
              warehouseId: row.warehouse_id,
              productId: row.product_id,
              accountableQty: Number(row.qty),
              skuVolumeM3: row.volume
                .div(row.qty.toString())
                .toDecimalPlaces(6),
              accountableVolumeM3: row.volume,
              cutoffAt,
              sourceBasis: {
                schemaVersion: 1,
                runId,
                contractId: contract.id,
                positions: row.basis,
              },
            },
          });
        }
        await tx.billingDailyRun.create({
          data: {
            id: runId,
            tenantId,
            contractId: contract.id,
            businessDate: date,
            cutoffAt,
            snapshotIds,
          },
        });
        // Price one seller/day total so tariff bands and rounding do not depend on
        // how the same physical volume is split between warehouses or products.
        const totalVolume = rows.reduce(
          (total, row) => total.plus(row.volume),
          new Prisma.Decimal(0),
        );
        if (totalVolume.greaterThan(0)) {
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                ownerScope: 'TENANT',
                tenantId,
                aggregateType: 'service_usage',
                aggregateId: runId,
                type: 'billing.service_requested',
                schemaVersion: 1,
                createdAt: cutoffAt,
                payload: {
                  tenantId,
                  type: 'STORAGE_M3_DAY',
                  qty: totalVolume.toString(),
                  refType: 'DAILY_STORAGE_RUN',
                  refId: runId,
                  contractId: contract.id,
                  eventAt: cutoffAt.toISOString(),
                },
              },
            ],
          });
        }
        return {
          id: runId,
          snapshotCount: snapshotIds.length,
          isReplay: false,
        };
      },
      { tenantId, jobId: day },
    );
  }
}
