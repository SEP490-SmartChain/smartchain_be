import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type BinLocation } from '@prisma/client';
import {
  PrismaClientKnownRequestError,
  PrismaClientUnknownRequestError,
} from '@prisma/client/runtime/library';

import { PrismaService, type OrcaDatabaseContext } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import {
  generateBinCodes,
  type LayoutPage,
  type WarehouseBin,
  type WarehouseZone,
} from '../domain/warehouse-layout.types';
import type {
  BulkBinsDto,
  CreateBinDto,
  CreateZoneDto,
  LayoutListDto,
  UpdateBinDto,
  UpdateZoneDto,
} from '../dto/warehouse-layout.dto';
import { WarehouseLayoutRepository } from './warehouse-layout.repository';

export function layoutError(
  reason: 'NOT_FOUND' | 'STALE' | 'INVALID' | 'DUPLICATE' | 'IN_USE',
): ApplicationError {
  return new ApplicationError({
    category:
      reason === 'NOT_FOUND'
        ? 'NOT_FOUND'
        : reason === 'INVALID'
          ? 'VALIDATION'
          : 'CONFLICT',
    code: `WAREHOUSE.LAYOUT_${reason}`,
    message: `Warehouse layout operation rejected: ${reason}.`,
    messageKey: `warehouse.layout${reason}`,
  });
}
const ZONE_SELECT = {
  id: true,
  warehouseId: true,
  code: true,
  zoneType: true,
  isActive: true,
  updatedAt: true,
} as const satisfies Prisma.WarehouseZoneSelect;
function bin(record: BinLocation): WarehouseBin {
  return {
    id: record.id,
    warehouseId: record.warehouseId,
    zoneId: record.zoneId,
    code: record.code,
    barcode: record.barcode,
    maxWeightG: record.maxWeightG.toString(),
    maxVolumeM3: record.maxVolumeM3.toString(),
    isActive: record.isActive,
    version: record.version,
  };
}
function page<T extends { readonly id: string }>(
  records: readonly T[],
  limit: number,
): LayoutPage<T> {
  const items = records.slice(0, limit);
  return {
    items,
    pagination: {
      limit,
      hasNext: records.length > limit,
      nextCursor: records.length > limit ? (items.at(-1)?.id ?? null) : null,
    },
  };
}

@Injectable()
export class PrismaWarehouseLayoutRepository extends WarehouseLayoutRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  private async run<T>(
    context: OrcaDatabaseContext,
    warehouseId: string,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.withOrcaActor(
        { ...context, warehouseId },
        async (tx) => {
          const warehouse = await tx.warehouse.findFirst({
            where: {
              id: warehouseId,
              ownershipScope: 'PLATFORM',
              deletedAt: null,
            },
          });
          if (!warehouse) throw layoutError('NOT_FOUND');
          return operation(tx);
        },
      );
    } catch (cause) {
      if (cause instanceof PrismaClientKnownRequestError) {
        if (cause.code === 'P2002') throw layoutError('DUPLICATE');
        if (cause.code === 'P2004') throw layoutError('IN_USE');
      }
      // Prisma 6 exposes PostgreSQL trigger CHECK errors as UnknownRequestError.
      // Match the driver code and our fixed trigger messages, never expose SQL text.
      if (
        cause instanceof PrismaClientUnknownRequestError &&
        /PostgresError \{ code: "23514", message: "(?:Zone has active bins|Capacity is below occupancy|Bin has stock, occupancy or open work|Bin requires an active zone and warehouse)"/.test(
          cause.message,
        )
      )
        throw layoutError('IN_USE');
      throw cause;
    }
  }

  override async listZones(
    context: OrcaDatabaseContext,
    warehouseId: string,
    query: LayoutListDto,
  ): Promise<LayoutPage<WarehouseZone>> {
    return this.run(context, warehouseId, async (tx) =>
      page(
        await tx.warehouseZone.findMany({
          where: { warehouseId },
          select: ZONE_SELECT,
          orderBy: { id: 'asc' },
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        }),
        query.limit,
      ),
    );
  }
  override async createZone(
    context: OrcaDatabaseContext,
    warehouseId: string,
    dto: CreateZoneDto,
  ): Promise<WarehouseZone> {
    return this.run(context, warehouseId, (tx) =>
      tx.warehouseZone.create({
        data: { warehouseId, ...dto },
        select: ZONE_SELECT,
      }),
    );
  }
  override async updateZone(
    context: OrcaDatabaseContext,
    warehouseId: string,
    id: string,
    dto: UpdateZoneDto,
  ): Promise<WarehouseZone> {
    return this.run(context, warehouseId, async (tx) => {
      const time = dto.expectedUpdatedAt.getTime();
      const rows = await tx.warehouseZone.updateManyAndReturn({
        where: {
          id,
          warehouseId,
          updatedAt: { gte: new Date(time), lt: new Date(time + 1) },
        },
        data: { zoneType: dto.zoneType, isActive: dto.isActive },
        select: ZONE_SELECT,
      });
      if (rows[0]) return rows[0];
      throw layoutError(
        (await tx.warehouseZone.findFirst({ where: { id, warehouseId } }))
          ? 'STALE'
          : 'NOT_FOUND',
      );
    });
  }
  override async listBins(
    context: OrcaDatabaseContext,
    warehouseId: string,
    query: LayoutListDto,
  ): Promise<LayoutPage<WarehouseBin>> {
    return this.run(context, warehouseId, async (tx) =>
      page(
        (
          await tx.binLocation.findMany({
            where: {
              warehouseId,
              ...(query.zoneId ? { zoneId: query.zoneId } : {}),
              ...(query.search
                ? {
                    OR: [
                      {
                        code: {
                          contains: query.search,
                          mode: 'insensitive' as const,
                        },
                      },
                      {
                        barcode: {
                          contains: query.search,
                          mode: 'insensitive' as const,
                        },
                      },
                    ],
                  }
                : {}),
            },
            orderBy: { id: 'asc' },
            take: query.limit + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
          })
        ).map(bin),
        query.limit,
      ),
    );
  }
  private async activeZone(
    tx: Prisma.TransactionClient,
    warehouseId: string,
    zoneId: string,
  ): Promise<WarehouseZone> {
    const zone = await tx.warehouseZone.findFirst({
      where: {
        id: zoneId,
        warehouseId,
        isActive: true,
        orcaWarehouse: { status: 'ACTIVE', deletedAt: null },
      },
    });
    if (!zone) throw layoutError('NOT_FOUND');
    return zone;
  }
  override async createBin(
    context: OrcaDatabaseContext,
    warehouseId: string,
    dto: CreateBinDto,
  ): Promise<WarehouseBin> {
    return this.run(context, warehouseId, async (tx) => {
      await this.activeZone(tx, warehouseId, dto.zoneId);
      if (new Prisma.Decimal(dto.maxVolumeM3).lte(0))
        throw layoutError('INVALID');
      const id = randomUUID();
      return bin(
        await tx.binLocation.create({
          data: {
            id,
            warehouseId,
            zoneId: dto.zoneId,
            code: dto.code,
            barcode: id,
            isActive: true,
            maxWeightG: BigInt(dto.maxWeightG),
            maxVolumeM3: dto.maxVolumeM3,
          },
        }),
      );
    });
  }
  override async bulkBins(
    context: OrcaDatabaseContext,
    warehouseId: string,
    dto: BulkBinsDto,
  ): Promise<readonly WarehouseBin[]> {
    return this.run(context, warehouseId, async (tx) => {
      const zone = await this.activeZone(tx, warehouseId, dto.zoneId);
      if (
        zone.zoneType !== 'STORAGE' ||
        new Prisma.Decimal(dto.maxVolumeM3).lte(0)
      )
        throw layoutError('INVALID');
      const warehouse = await tx.warehouse.findFirst({
        where: { id: warehouseId },
      });
      if (!warehouse) throw layoutError('NOT_FOUND');
      const codes = generateBinCodes(warehouse.code, zone.code, dto);
      if (!codes.length) throw layoutError('INVALID');
      await tx.binLocation.createMany({
        data: codes.map((code) => ({
          warehouseId,
          zoneId: dto.zoneId,
          code,
          barcode: code,
          isActive: true,
          maxWeightG: BigInt(dto.maxWeightG),
          maxVolumeM3: dto.maxVolumeM3,
        })),
        skipDuplicates: true,
      });
      const rows = await tx.binLocation.findMany({
        where: { warehouseId, code: { in: [...codes] } },
        orderBy: { code: 'asc' },
      });
      if (
        rows.length !== codes.length ||
        rows.some(
          (row) =>
            row.zoneId !== dto.zoneId ||
            !row.isActive ||
            row.maxWeightG !== BigInt(dto.maxWeightG) ||
            !row.maxVolumeM3.equals(dto.maxVolumeM3),
        )
      )
        throw layoutError('DUPLICATE');
      return rows.map(bin);
    });
  }
  override async updateBin(
    context: OrcaDatabaseContext,
    warehouseId: string,
    id: string,
    dto: UpdateBinDto,
  ): Promise<WarehouseBin> {
    if (new Prisma.Decimal(dto.maxVolumeM3).lte(0))
      throw layoutError('INVALID');
    return this.run(context, warehouseId, async (tx) => {
      const rows = await tx.binLocation.updateManyAndReturn({
        where: { id, warehouseId, version: dto.expectedVersion },
        data: {
          maxWeightG: BigInt(dto.maxWeightG),
          maxVolumeM3: dto.maxVolumeM3,
          isActive: dto.isActive,
          version: { increment: 1 },
        },
      });
      if (rows[0]) return bin(rows[0]);
      throw layoutError(
        (await tx.binLocation.findFirst({ where: { id, warehouseId } }))
          ? 'STALE'
          : 'NOT_FOUND',
      );
    });
  }
}
