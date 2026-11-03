import { Injectable } from '@nestjs/common';
import { Prisma, type TransportMode } from '@prisma/client';
import { PrismaService, type OrcaPlatformRlsContext } from '@orca/db';
import type { ApplicationError } from '@orca/shared';

import {
  carrierNotFound,
  carrierCatalogErrors,
} from '../domain/catalog.errors';
import type {
  CarrierZoneCodeResponseDto,
  CarrierZoneListQueryDto,
  CarrierZoneResponseDto,
  CreateCarrierServiceDto,
  CreateCarrierZoneDto,
  UpdateCarrierDto,
  UpdateCarrierServiceDto,
  UpdateCarrierZoneDto,
} from '../dto/carrier-catalog-write.dto';
import type { CarrierServiceDto } from '../dto/carrier-response.dto';

type WriteAction = 'carrier.create' | 'carrier.update' | 'carrier.delete';
type Tx = Prisma.TransactionClient;

export interface CarrierSnapshot {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly monthlyPurchaseVolumeCount: number;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

/** Compares at millisecond precision: JS dates cannot carry PostgreSQL microseconds. */
function isFresh(current: Date, expectedIso: string): boolean {
  return current.getTime() === new Date(expectedIso).getTime();
}

function serviceView(row: {
  id: string;
  carrierId: string;
  code: string;
  name: string;
  transportMode: TransportMode;
  volumetricDivisor: number;
  maxWeightG: number | null;
  maxLengthCm: Prisma.Decimal | null;
  maxWidthCm: Prisma.Decimal | null;
  maxHeightCm: Prisma.Decimal | null;
  maxDimensionSumCm: Prisma.Decimal | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): CarrierServiceDto {
  const num = (value: Prisma.Decimal | null) =>
    value === null ? null : Number(value);
  return {
    id: row.id,
    carrierId: row.carrierId,
    code: row.code,
    name: row.name,
    transportMode: row.transportMode,
    volumetricDivisor: row.volumetricDivisor,
    maxWeightG: row.maxWeightG,
    maxLengthCm: num(row.maxLengthCm),
    maxWidthCm: num(row.maxWidthCm),
    maxHeightCm: num(row.maxHeightCm),
    maxDimensionSumCm: num(row.maxDimensionSumCm),
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function zoneView(row: {
  id: string;
  carrierId: string;
  fromProvince: string;
  toProvince: string;
  zone: string;
  etaDays: number;
  createdAt: Date;
  updatedAt: Date;
}): CarrierZoneResponseDto {
  return {
    id: row.id,
    carrierId: row.carrierId,
    fromProvince: row.fromProvince,
    toProvince: row.toProvince,
    zone: row.zone,
    etaDays: row.etaDays,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function assertDimensionSum(limits: {
  maxLengthCm: unknown;
  maxWidthCm: unknown;
  maxHeightCm: unknown;
  maxDimensionSumCm: unknown;
}): void {
  if (limits.maxDimensionSumCm === null) return;
  const sum = Number(limits.maxDimensionSumCm);
  for (const value of [
    limits.maxLengthCm,
    limits.maxWidthCm,
    limits.maxHeightCm,
  ]) {
    if (value !== null && Number(value) > sum)
      throw carrierCatalogErrors.serviceInvalidLimits();
  }
}

/**
 * Platform-admin writes to the carrier catalogue (carriers, services, zone routes).
 * Creating catalogue rows never registers a carrier adapter: dispatch still needs code.
 */
@Injectable()
export class CarrierCatalogWriteRepository {
  constructor(private readonly prisma: PrismaService) {}

  private async run<T>(
    context: OrcaPlatformRlsContext,
    action: WriteAction,
    work: (tx: Tx) => Promise<T>,
    onDuplicate?: () => ApplicationError,
  ): Promise<T> {
    try {
      return await this.prisma.withOrcaContext({ ...context, action }, work);
    } catch (error) {
      if (onDuplicate && isUniqueViolation(error)) throw onDuplicate();
      throw error;
    }
  }

  /** Row lock serializes concurrent catalogue edits of one carrier. */
  private async lockCarrier(tx: Tx, carrierId: string) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM carriers WHERE id = ${carrierId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (rows.length === 0) throw carrierNotFound(carrierId);
    return tx.carrier.findUniqueOrThrow({ where: { id: carrierId } });
  }

  createCarrier(
    context: OrcaPlatformRlsContext,
    input: {
      code: string;
      name: string;
      isActive?: boolean;
      monthlyPurchaseVolumeCount?: number;
    },
  ) {
    return this.run(
      context,
      'carrier.create',
      async (tx) => {
        const created = await tx.carrier.create({
          data: {
            code: input.code,
            name: input.name,
            isActive: input.isActive ?? false,
            monthlyPurchaseVolumeCount: input.monthlyPurchaseVolumeCount ?? 0,
          },
        });
        return snapshot(created);
      },
      () => carrierCatalogErrors.carrierCodeDuplicate(input.code),
    );
  }

  updateCarrier(
    context: OrcaPlatformRlsContext,
    id: string,
    input: UpdateCarrierDto,
  ) {
    return this.run(context, 'carrier.update', async (tx) => {
      const current = await this.lockCarrier(tx, id);
      if (!isFresh(current.updatedAt, input.expectedUpdatedAt))
        throw carrierCatalogErrors.carrierStaleUpdate(id);
      const updated = await tx.carrier.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          ...(input.monthlyPurchaseVolumeCount !== undefined
            ? { monthlyPurchaseVolumeCount: input.monthlyPurchaseVolumeCount }
            : {}),
        },
      });
      return { before: snapshot(current), after: snapshot(updated) };
    });
  }

  async createService(
    context: OrcaPlatformRlsContext,
    carrierId: string,
    input: CreateCarrierServiceDto,
  ) {
    const limits = {
      maxWeightG: input.maxWeightG ?? null,
      maxLengthCm: input.maxLengthCm ?? null,
      maxWidthCm: input.maxWidthCm ?? null,
      maxHeightCm: input.maxHeightCm ?? null,
      maxDimensionSumCm: input.maxDimensionSumCm ?? null,
    };
    assertDimensionSum(limits);
    return this.run(
      context,
      'carrier.create',
      async (tx) => {
        await this.lockCarrier(tx, carrierId);
        const created = await tx.carrierService.create({
          data: {
            carrierId,
            code: input.code,
            name: input.name,
            transportMode: input.transportMode,
            volumetricDivisor: input.volumetricDivisor,
            isActive: input.isActive ?? true,
            ...limits,
          },
        });
        return serviceView(created);
      },
      () => carrierCatalogErrors.serviceCodeDuplicate(input.code),
    );
  }

  updateService(
    context: OrcaPlatformRlsContext,
    carrierId: string,
    serviceId: string,
    input: UpdateCarrierServiceDto,
  ) {
    return this.run(context, 'carrier.update', async (tx) => {
      await this.lockCarrier(tx, carrierId);
      const current = await tx.carrierService.findFirst({
        where: { id: serviceId, carrierId, deletedAt: null },
      });
      if (!current) throw carrierCatalogErrors.serviceNotFound(serviceId);
      if (!isFresh(current.updatedAt, input.expectedUpdatedAt))
        throw carrierCatalogErrors.serviceStaleUpdate(serviceId);
      if (
        input.volumetricDivisor !== undefined &&
        input.volumetricDivisor !== current.volumetricDivisor &&
        (await tx.carrierRateCard.count({
          where: { serviceId, deletedAt: null },
        })) > 0
      )
        throw carrierCatalogErrors.serviceInUse(serviceId);
      const next = {
        maxWeightG:
          input.maxWeightG === undefined
            ? current.maxWeightG
            : input.maxWeightG,
        maxLengthCm:
          input.maxLengthCm === undefined
            ? current.maxLengthCm
            : input.maxLengthCm,
        maxWidthCm:
          input.maxWidthCm === undefined
            ? current.maxWidthCm
            : input.maxWidthCm,
        maxHeightCm:
          input.maxHeightCm === undefined
            ? current.maxHeightCm
            : input.maxHeightCm,
        maxDimensionSumCm:
          input.maxDimensionSumCm === undefined
            ? current.maxDimensionSumCm
            : input.maxDimensionSumCm,
      };
      assertDimensionSum(next);
      const updated = await tx.carrierService.update({
        where: { id: serviceId },
        data: {
          ...next,
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.transportMode !== undefined
            ? { transportMode: input.transportMode }
            : {}),
          ...(input.volumetricDivisor !== undefined
            ? { volumetricDivisor: input.volumetricDivisor }
            : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });
      return { before: serviceView(current), after: serviceView(updated) };
    });
  }

  private async assertCarrierExists(carrierId: string): Promise<void> {
    const carrier = await this.prisma.carrier.findFirst({
      where: { id: carrierId, deletedAt: null },
      select: { id: true },
    });
    if (!carrier) throw carrierNotFound(carrierId);
  }

  async listZones(carrierId: string, query: CarrierZoneListQueryDto) {
    await this.assertCarrierExists(carrierId);
    const rows = await this.prisma.carrierZone.findMany({
      where: {
        carrierId,
        ...(query.fromProvince ? { fromProvince: query.fromProvince } : {}),
        ...(query.toProvince ? { toProvince: query.toProvince } : {}),
        ...(query.zone ? { zone: query.zone } : {}),
      },
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      orderBy: [
        { zone: 'asc' },
        { fromProvince: 'asc' },
        { toProvince: 'asc' },
        { id: 'asc' },
      ],
    });
    const hasNext = rows.length > query.limit;
    const items = hasNext ? rows.slice(0, query.limit) : rows;
    return {
      items: items.map(zoneView),
      pagination: {
        limit: query.limit,
        hasNext,
        nextCursor: hasNext ? (items[items.length - 1]?.id ?? null) : null,
      },
    };
  }

  async listZoneCodes(
    carrierId: string,
  ): Promise<CarrierZoneCodeResponseDto[]> {
    await this.assertCarrierExists(carrierId);
    const groups = await this.prisma.carrierZone.groupBy({
      by: ['zone'],
      where: { carrierId },
      _count: { _all: true },
      orderBy: { zone: 'asc' },
    });
    return groups.map((g) => ({ zone: g.zone, routeCount: g._count._all }));
  }

  private async assertProvinces(tx: Tx, codes: readonly string[]) {
    const unique = [...new Set(codes)];
    const found = await tx.adminDivision.findMany({
      where: { code: { in: unique }, type: 'PROVINCE' },
      select: { code: true },
    });
    const known = new Set(found.map((p) => p.code));
    const missing = unique.filter((code) => !known.has(code));
    if (missing.length > 0)
      throw carrierCatalogErrors.provinceNotFound(missing);
  }

  /** A code stays valid while another route of the carrier still defines it. */
  private async assertZoneCodeReleasable(
    tx: Tx,
    carrierId: string,
    routeId: string,
    zone: string,
  ) {
    const [otherRoutes, rateCards] = await Promise.all([
      tx.carrierZone.count({
        where: { carrierId, zone, NOT: { id: routeId } },
      }),
      tx.carrierRateCard.count({
        where: { carrierId, zone, deletedAt: null },
      }),
    ]);
    if (otherRoutes === 0 && rateCards > 0)
      throw carrierCatalogErrors.zoneInUse(zone);
  }

  createZone(
    context: OrcaPlatformRlsContext,
    carrierId: string,
    input: CreateCarrierZoneDto,
  ) {
    return this.run(
      context,
      'carrier.create',
      async (tx) => {
        await this.lockCarrier(tx, carrierId);
        await this.assertProvinces(tx, [input.fromProvince, input.toProvince]);
        const created = await tx.carrierZone.create({
          data: {
            carrierId,
            fromProvince: input.fromProvince,
            toProvince: input.toProvince,
            zone: input.zone,
            etaDays: input.etaDays,
          },
        });
        return zoneView(created);
      },
      () =>
        carrierCatalogErrors.zoneRouteDuplicate(
          input.fromProvince,
          input.toProvince,
        ),
    );
  }

  updateZone(
    context: OrcaPlatformRlsContext,
    carrierId: string,
    zoneId: string,
    input: UpdateCarrierZoneDto,
  ) {
    return this.run(context, 'carrier.update', async (tx) => {
      await this.lockCarrier(tx, carrierId);
      const current = await tx.carrierZone.findFirst({
        where: { id: zoneId, carrierId },
      });
      if (!current) throw carrierCatalogErrors.zoneNotFound(zoneId);
      if (!isFresh(current.updatedAt, input.expectedUpdatedAt))
        throw carrierCatalogErrors.zoneStaleUpdate(zoneId);
      if (input.zone !== undefined && input.zone !== current.zone)
        await this.assertZoneCodeReleasable(
          tx,
          carrierId,
          zoneId,
          current.zone,
        );
      const updated = await tx.carrierZone.update({
        where: { id: zoneId },
        data: {
          ...(input.zone !== undefined ? { zone: input.zone } : {}),
          ...(input.etaDays !== undefined ? { etaDays: input.etaDays } : {}),
        },
      });
      return { before: zoneView(current), after: zoneView(updated) };
    });
  }

  deleteZone(
    context: OrcaPlatformRlsContext,
    carrierId: string,
    zoneId: string,
  ) {
    return this.run(context, 'carrier.delete', async (tx) => {
      await this.lockCarrier(tx, carrierId);
      const current = await tx.carrierZone.findFirst({
        where: { id: zoneId, carrierId },
      });
      if (!current) throw carrierCatalogErrors.zoneNotFound(zoneId);
      await this.assertZoneCodeReleasable(tx, carrierId, zoneId, current.zone);
      await tx.carrierZone.delete({ where: { id: zoneId } });
      return { before: zoneView(current), after: null };
    });
  }
}

function snapshot(row: CarrierSnapshot): CarrierSnapshot {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    isActive: row.isActive,
    monthlyPurchaseVolumeCount: row.monthlyPurchaseVolumeCount,
  };
}
