import { Injectable, Logger } from '@nestjs/common';
import { Prisma, RateScenarioSource } from '@prisma/client';
import { PrismaService } from '@orca/db';

import {
  planRateSamples,
  representativeRoutes,
  type SampleDefaultRoute,
  type SampleOrderGroup,
  type SamplePlannerConfig,
} from '../domain/sample-planner';

const MAX_HISTORY_ROWS = 20_000;
const MAX_DIVISIONS = 20_000;
const MAX_DEFAULT_ROUTES = 300;
const UNKNOWN_WARD_DAYS = 30;

interface PlannerConfigRecord {
  id: string;
  fallbackWeightPointsG: number[];
  defaultRoutes: Prisma.JsonValue;
  thresholdOffsetsG: number[];
  historyLookbackDays: number;
  maxHistoryGroups: number;
  maxSamplesPerWarehouse: number;
  maxSamplesPerCarrier: number;
  maxTotalSamples: number;
  defaultLengthCm: number;
  defaultWidthCm: number;
  defaultHeightCm: number;
  version: number;
}

function parseDefaultRoutes(value: Prisma.JsonValue): SampleDefaultRoute[] {
  if (!Array.isArray(value)) return [];
  const routes: SampleDefaultRoute[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, Prisma.JsonValue>;
    if (
      typeof row['originProvinceCode'] !== 'string' ||
      typeof row['destinationProvinceCode'] !== 'string' ||
      typeof row['originZone'] !== 'string' ||
      typeof row['destinationZone'] !== 'string' ||
      (row['receiverArea'] !== 'WARD' && row['receiverArea'] !== 'COMMUNE')
    )
      continue;
    routes.push({
      originProvinceCode: row['originProvinceCode'],
      destinationProvinceCode: row['destinationProvinceCode'],
      originZone: row['originZone'],
      destinationZone: row['destinationZone'],
      receiverArea: row['receiverArea'],
    });
  }
  return routes;
}

function weightPoint(
  actualWeightG: number,
  configured: readonly number[],
): number {
  return configured.find((weight) => weight >= actualWeightG) ?? actualWeightG;
}

@Injectable()
export class RateSamplePlannerService {
  private readonly logger = new Logger(RateSamplePlannerService.name);

  constructor(private readonly db: PrismaService) {}

  getConfig() {
    return this.db.withOrcaContext(
      {
        actorScope: 'SYSTEM',
        systemJob: 'rate_collection',
        action: 'carrier_purchase.read',
      },
      (tx) =>
        tx.rateSamplePlannerConfig.findUnique({ where: { id: 'default' } }),
    );
  }

  /** Regenerate configured AUTO groups idempotently before every manual or scheduled quote run. */
  async ensureGenerated(): Promise<{
    generated: number;
    historyGroups: number;
    configVersion: number;
  }> {
    const config = (await this.db.withSystemJobContext(
      'rate_collection',
      'carrier_purchase.read',
      (tx) =>
        tx.rateSamplePlannerConfig.findUnique({ where: { id: 'default' } }),
    )) as PlannerConfigRecord | null;
    if (!config) throw new Error('RATE_SAMPLE_PLANNER.CONFIG_MISSING');
    const plannerConfig: SamplePlannerConfig = {
      fallbackWeightPointsG: config.fallbackWeightPointsG,
      defaultRoutes: parseDefaultRoutes(config.defaultRoutes),
      thresholdOffsetsG: config.thresholdOffsetsG,
      maxHistoryGroups: config.maxHistoryGroups,
      maxSamplesPerWarehouse: config.maxSamplesPerWarehouse,
      maxSamplesPerCarrier: config.maxSamplesPerCarrier,
      maxTotalSamples: config.maxTotalSamples,
    };

    const [
      warehouses,
      divisions,
      services,
      cards,
      carrierZones,
      connectedAccounts,
    ] = await Promise.all([
      this.db.withSystemJobContext('rate_collection', 'warehouse.read', (tx) =>
        tx.warehouse.findMany({
          where: {
            tenantId: null,
            ownershipScope: 'PLATFORM',
            status: 'ACTIVE',
            deletedAt: null,
          },
          select: {
            id: true,
            provinceCode: true,
            wardCode: true,
            region: true,
          },
          orderBy: { id: 'asc' },
          take: 1000,
        }),
      ),
      this.db.withSystemJobContext('rate_collection', 'carrier.read', (tx) =>
        tx.adminDivision.findMany({
          where: { type: { in: ['PROVINCE', 'WARD'] } },
          select: { code: true, parentCode: true, type: true, name: true },
          orderBy: { code: 'asc' },
          take: MAX_DIVISIONS,
        }),
      ),
      this.db.withSystemJobContext('rate_collection', 'carrier.read', (tx) =>
        tx.carrierService.findMany({
          where: {
            isActive: true,
            deletedAt: null,
            carrier: { isActive: true, deletedAt: null },
          },
          select: { id: true, carrierId: true, maxWeightG: true },
          orderBy: [{ carrierId: 'asc' }, { id: 'asc' }],
          take: 500,
        }),
      ),
      this.db.withSystemJobContext(
        'rate_collection',
        'carrier_purchase.read',
        (tx) =>
          tx.carrierRateCard.findMany({
            where: {
              tenantId: null,
              status: 'PUBLISHED',
              deletedAt: null,
              effectiveAt: { lte: new Date() },
              OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date() } }],
            },
            select: {
              serviceId: true,
              minWeightG: true,
              baseWeightG: true,
              stepWeightG: true,
              maxWeightG: true,
            },
            take: 5000,
          }),
      ),
      this.db.withSystemJobContext('rate_collection', 'carrier.read', (tx) =>
        tx.carrierZone.findMany({
          select: {
            carrierId: true,
            fromProvince: true,
            toProvince: true,
            zone: true,
          },
          take: 10000,
        }),
      ),
      this.db.withSystemJobContext('rate_collection', 'carrier.read', (tx) =>
        tx.carrierAccount.findMany({
          where: {
            environment: 'SANDBOX',
            status: 'CONNECTED',
            orcaCarrier: { isActive: true, deletedAt: null },
            orcaWarehouse: {
              tenantId: null,
              ownershipScope: 'PLATFORM',
              status: 'ACTIVE',
              deletedAt: null,
            },
          },
          select: { carrierId: true, warehouseId: true },
          orderBy: [{ carrierId: 'asc' }, { warehouseId: 'asc' }],
          take: 2000,
        }),
      ),
    ]);
    const platformWarehouses = warehouses.filter(
      (warehouse) => warehouse.wardCode && warehouse.provinceCode,
    );
    if (!platformWarehouses.length || !services.length) {
      this.logger.warn(
        `Rate sample planner has no input: warehouses=${warehouses.length} usableWarehouses=${platformWarehouses.length} services=${services.length}`,
      );
      await this.db.withSystemJobContext(
        'rate_collection',
        'carrier_purchase.update',
        (tx) =>
          tx.rateCollectionScenario.updateMany({
            where: { sourceKind: RateScenarioSource.AUTO, isActive: true },
            data: { isActive: false },
          }),
      );
      return { generated: 0, historyGroups: 0, configVersion: config.version };
    }

    // With no explicit planner routes, sample representative destinations of every carrier
    // zone from each warehouse province, so each zone's tariff can be rebuilt from API prices.
    if (plannerConfig.defaultRoutes.length === 0) {
      plannerConfig.defaultRoutes = representativeRoutes({
        zones: carrierZones,
        originRegion: new Map(
          platformWarehouses.map((warehouse) => [
            warehouse.provinceCode,
            warehouse.region,
          ]),
        ),
      }).slice(0, MAX_DEFAULT_ROUTES);
    }

    const cutoff = new Date(
      Date.now() - config.historyLookbackDays * 86_400_000,
    );
    const orders = await this.db.withSystemJobContext(
      'rate_collection',
      'orders.read',
      (tx) =>
        tx.order.findMany({
          where: { status: 'DELIVERED', createdAt: { gte: cutoff } },
          select: {
            id: true,
            toProvinceCode: true,
            toWardCode: true,
            codAmount: true,
          },
          orderBy: { createdAt: 'desc' },
          take: MAX_HISTORY_ROWS,
        }),
    );
    const orderById = new Map(orders.map((order) => [order.id, order]));
    const warehouseIds = new Set(
      platformWarehouses.map((warehouse) => warehouse.id),
    );
    const parcels = orders.length
      ? await this.db.withSystemJobContext(
          'rate_collection',
          'execution.read',
          (tx) =>
            tx.fulfillmentOrder.findMany({
              where: {
                parentOrderId: { in: [...orderById.keys()] },
                handedOverAt: { not: null },
                warehouseId: { in: [...warehouseIds] },
              },
              select: {
                parentOrderId: true,
                warehouseId: true,
                chargeableWeightG: true,
              },
              take: MAX_HISTORY_ROWS,
            }),
        )
      : [];
    const warehouseById = new Map(
      platformWarehouses.map((row) => [row.id, row]),
    );
    const routeZone = new Map(
      carrierZones.map((row) => [
        `${row.fromProvince}|${row.toProvince}`,
        row.zone,
      ]),
    );
    const grouped = new Map<string, SampleOrderGroup>();
    for (const parcel of parcels) {
      const order = orderById.get(parcel.parentOrderId);
      const warehouse = warehouseById.get(parcel.warehouseId);
      if (
        !order ||
        !warehouse ||
        !order.toWardCode ||
        parcel.chargeableWeightG < 1
      )
        continue;
      const representativeWeight = weightPoint(
        parcel.chargeableWeightG,
        config.fallbackWeightPointsG,
      );
      const cod = Number(order.codAmount) > 0;
      const key = [
        warehouse.id,
        order.toProvinceCode,
        order.toWardCode,
        representativeWeight,
        cod ? 'COD' : 'PREPAID',
      ].join('|');
      const previous = grouped.get(key);
      if (previous) {
        previous.orderCount += 1;
        if (cod)
          previous.codValueVnd = Math.round(
            (previous.codValueVnd * (previous.orderCount - 1) +
              Number(order.codAmount)) /
              previous.orderCount,
          );
      } else {
        grouped.set(key, {
          warehouseId: warehouse.id,
          destinationProvinceCode: order.toProvinceCode,
          destinationWardCode: order.toWardCode,
          originZone: warehouse.region,
          destinationZone:
            routeZone.get(
              `${warehouse.provinceCode}|${order.toProvinceCode}`,
            ) ?? order.toProvinceCode,
          weightG: representativeWeight,
          codValueVnd: cod ? Number(order.codAmount) : 0,
          orderCount: 1,
        });
      }
    }

    // A ward a carrier reported as unknown (GHN still misses some 2025 wards) is not sampled
    // again, so the next ward of the same province represents it.
    const unknownWards = await this.db.withSystemJobContext(
      'rate_collection',
      'carrier_purchase.read',
      (tx) =>
        tx.rateQuoteObservation.findMany({
          where: {
            errorCode: { endsWith: '_WARD_NOT_FOUND' },
            recordedAt: {
              gte: new Date(Date.now() - UNKNOWN_WARD_DAYS * 86_400_000),
            },
          },
          select: { scenario: { select: { destinationDivisionCode: true } } },
          take: 1000,
        }),
    );
    const skippedWards = new Set(
      unknownWards.map((row) => row.scenario.destinationDivisionCode),
    );
    const provinceForDivision = new Map(
      divisions
        .filter((row) => row.type === 'WARD' && row.parentCode)
        .map((row) => [row.code, row.parentCode!]),
    );
    const destinationPoints = divisions
      .filter(
        (row) =>
          row.type === 'WARD' && row.parentCode && !skippedWards.has(row.code),
      )
      .map((row) => ({
        provinceCode: provinceForDivision.get(row.code)!,
        divisionCode: row.code,
        // Carriers charge rural communes (xã, đặc khu) more than urban wards (phường).
        receiverArea: /^(Xã|Đặc khu)\s/u.test(row.name)
          ? ('COMMUNE' as const)
          : ('WARD' as const),
      }));
    const thresholds = new Map<
      string,
      { serviceId: string; weightG: number }
    >();
    for (const service of services)
      if (service.maxWeightG)
        thresholds.set(`${service.id}|${service.maxWeightG}`, {
          serviceId: service.id,
          weightG: service.maxWeightG,
        });
    for (const card of cards) {
      for (const weightG of [
        card.minWeightG,
        card.baseWeightG,
        card.baseWeightG + card.stepWeightG,
        card.maxWeightG,
      ].filter((value): value is number => value !== null && value > 0))
        thresholds.set(`${card.serviceId}|${weightG}`, {
          serviceId: card.serviceId,
          weightG,
        });
    }

    const connectedWarehouseCarrierPairs = new Set(
      connectedAccounts.map(
        (account) => `${account.warehouseId}|${account.carrierId}`,
      ),
    );
    const planned = planRateSamples({
      warehouses: platformWarehouses.map((row) => ({
        warehouseId: row.id,
        provinceCode: row.provinceCode,
        wardCode: row.wardCode,
        regionCode: row.region,
      })),
      destinationPoints,
      orderGroups: [...grouped.values()],
      services: services.map((row) => ({
        id: row.id,
        carrierId: row.carrierId,
        maxWeightG: row.maxWeightG,
      })),
      thresholds: [...thresholds.values()],
      config: plannerConfig,
    }).filter((sample) =>
      connectedWarehouseCarrierPairs.has(
        `${sample.warehouseId}|${sample.carrierId}`,
      ),
    );
    this.logger.log(
      `Rate sample planner: warehouses=${platformWarehouses.length} services=${services.length} historyGroups=${grouped.size} destinationPoints=${destinationPoints.length} routes=${plannerConfig.defaultRoutes.length} planned=${planned.length}`,
    );
    const existing = await this.db.withSystemJobContext(
      'rate_collection',
      'carrier_purchase.read',
      (tx) =>
        tx.rateCollectionScenario.findMany({
          where: {
            sourceKind: RateScenarioSource.AUTO,
            carrierId: {
              in: [...new Set(planned.map((row) => row.carrierId))],
            },
            sampleGroupId: {
              in: [...new Set(planned.map((row) => row.sampleGroupId))],
            },
          },
          select: { carrierId: true, serviceId: true, sampleGroupId: true },
          take: 50000,
        }),
    );
    const existingKeys = new Set(
      existing.map(
        (row) => `${row.carrierId}|${row.serviceId}|${row.sampleGroupId}`,
      ),
    );
    const newSamples = planned.filter(
      (sample) =>
        !existingKeys.has(
          `${sample.carrierId}|${sample.serviceId}|${sample.sampleGroupId}`,
        ),
    );
    const generated = await this.db.withSystemJobContext(
      'rate_collection',
      'carrier_purchase.create',
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('rate-sample-planner:global',0))`;
        const rows: Prisma.RateCollectionScenarioCreateManyInput[] =
          newSamples.map((sample) => ({
            carrierId: sample.carrierId,
            serviceId: sample.serviceId,
            name: sample.name,
            originZone: sample.originZone.slice(0, 80),
            destZone: sample.destZone.slice(0, 80),
            receiverArea: sample.receiverArea,
            originDivisionCode: sample.originDivisionCode,
            destinationDivisionCode: sample.destinationDivisionCode,
            weightG: sample.weightG,
            lengthCm: config.defaultLengthCm,
            widthCm: config.defaultWidthCm,
            heightCm: config.defaultHeightCm,
            declaredValueVnd: new Prisma.Decimal(0),
            codValueVnd: new Prisma.Decimal(sample.codValueVnd),
            isCod: sample.codValueVnd > 0,
            sourceKind: RateScenarioSource.AUTO,
            sampleGroupId: sample.sampleGroupId,
            sampleOrderCount: sample.sampleOrderCount,
            originWarehouseId: sample.warehouseId,
            isSample: true,
            createdByPlatformUserId: null,
          }));
        if (!rows.length) return 0;
        const result = await tx.rateCollectionScenario.createMany({
          data: rows,
          skipDuplicates: true,
        });
        return result.count;
      },
    );
    // AUTO routes the current plan no longer asks for (an unknown ward, a changed zone) stop
    // being quoted; they stay in history and an admin can resume them.
    const plannedKeys = new Set(
      planned.map(
        (row) => `${row.carrierId}|${row.serviceId}|${row.sampleGroupId}`,
      ),
    );
    const activeAuto = await this.db.withSystemJobContext(
      'rate_collection',
      'carrier_purchase.read',
      (tx) =>
        tx.rateCollectionScenario.findMany({
          where: { sourceKind: RateScenarioSource.AUTO, isActive: true },
          select: {
            id: true,
            carrierId: true,
            serviceId: true,
            sampleGroupId: true,
          },
          take: 50000,
        }),
    );
    const retiredIds = activeAuto
      .filter(
        (row) =>
          !row.sampleGroupId ||
          !plannedKeys.has(
            `${row.carrierId}|${row.serviceId}|${row.sampleGroupId}`,
          ),
      )
      .map((row) => row.id);
    const retired = retiredIds.length
      ? await this.db.withSystemJobContext(
          'rate_collection',
          'carrier_purchase.update',
          (tx) =>
            tx.rateCollectionScenario.updateMany({
              where: { id: { in: retiredIds }, isActive: true },
              data: { isActive: false },
            }),
        )
      : { count: 0 };
    if (retired.count)
      this.logger.log(
        `Rate sample planner paused ${retired.count} AUTO routes outside the current plan`,
      );
    return {
      generated,
      historyGroups: grouped.size,
      configVersion: config.version,
    };
  }
}
