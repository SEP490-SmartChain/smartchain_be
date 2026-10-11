import { Injectable } from '@nestjs/common';
import { OwnershipScope, type Prisma } from '@prisma/client';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';

import { PrismaService, type OrcaDatabaseContext } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import type {
  WarehouseOutstanding,
  WarehouseDowntime,
  ScheduleDowntimeCommand,
  CreateWarehouseCommand,
  SetWarehouseStatusCommand,
  UpdateWarehouseCommand,
  Warehouse,
  WarehouseListFilter,
  WarehousePage,
  WarehouseCalendar,
} from '../domain/warehouse.types';
import { WarehouseRepository } from './warehouse.repository';

type WarehouseRecord = Prisma.WarehouseGetPayload<
  import('@prisma/client').Prisma.WarehouseDefaultArgs
>;

@Injectable()
export class PrismaWarehouseRepository extends WarehouseRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override calendar(context: OrcaDatabaseContext, id: string, at: Date) {
    return this.db.withOrcaActor(context, async (tx) => {
      const rows = await tx.$queryRaw<{ calendar: WarehouseCalendar | null }[]>`
        SELECT public.orca_warehouse_calendar(${id}::uuid, ${at}::timestamptz) AS calendar`;
      if (!rows[0]?.calendar) throw warehouseConflict('NOT_FOUND');
      return rows[0].calendar;
    });
  }

  override async create(
    context: OrcaDatabaseContext,
    command: CreateWarehouseCommand,
  ): Promise<Warehouse> {
    this.checkHours(
      command.operatingStartMinute ?? 480,
      command.operatingEndMinute ?? 1080,
      command.cutoffMinute ?? 840,
    );
    return this.db.withOrcaActor(context, async (tx) => {
      const existing = await tx.warehouse.findFirst({
        where: {
          ownershipScope: OwnershipScope.PLATFORM,
          code: command.code,
          deletedAt: null,
        },
      });
      if (existing) {
        throw new ApplicationError({
          category: 'CONFLICT',
          code: 'WAREHOUSE.CODE_ALREADY_EXISTS',
          message: 'Warehouse code already exists in this workspace.',
          messageKey: 'warehouse.codeAlreadyExists',
        });
      }

      let record: WarehouseRecord;
      try {
        record = await tx.warehouse.create({
          data: {
            tenantId: null,
            ownershipScope: OwnershipScope.PLATFORM,
            code: command.code,
            name: command.name,
            address: command.address,
            provinceCode: command.provinceCode,
            districtCode: command.districtCode,
            wardCode: command.wardCode,
            latitude: command.latitude,
            longitude: command.longitude,
            dailyCapacity: command.dailyCapacity,
            priority: command.priority ?? 0,
            region: command.region ?? 'SOUTH',
            timeZone: command.timeZone,
            cutoffMinute: command.cutoffMinute,
            operatingStartMinute: command.operatingStartMinute,
            operatingEndMinute: command.operatingEndMinute,
            contactName: command.contactName,
            contactPhone: command.contactPhone,
            contactEmail: command.contactEmail,
          },
        });
      } catch (cause) {
        if (
          cause instanceof PrismaClientKnownRequestError &&
          cause.code === 'P2002'
        ) {
          throw new ApplicationError({
            category: 'CONFLICT',
            code: 'WAREHOUSE.CODE_ALREADY_EXISTS',
            message: 'Warehouse code already exists in the ORCA network.',
            messageKey: 'warehouse.codeAlreadyExists',
            cause,
          });
        }
        throw cause;
      }
      return this.toWarehouse(record);
    });
  }

  override async list(
    context: OrcaDatabaseContext,
    filter: WarehouseListFilter,
  ): Promise<WarehousePage> {
    return this.db.withOrcaActor(context, async (tx) => {
      const records = await tx.warehouse.findMany({
        where: {
          ownershipScope: OwnershipScope.PLATFORM,
          deletedAt: null,
          ...(filter.status ? { status: filter.status } : {}),
          ...(filter.search
            ? {
                OR: [
                  { name: { contains: filter.search, mode: 'insensitive' } },
                  { code: { contains: filter.search, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        orderBy: [{ priority: 'desc' }, { id: 'asc' }],
        ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
        take: filter.limit + 1,
      });

      const hasNext = records.length > filter.limit;
      const page = records.slice(0, filter.limit);

      return {
        items: page.map((record) => this.toWarehouse(record)),
        pagination: {
          limit: filter.limit,
          hasNext,
          nextCursor: hasNext ? (page.at(-1)?.id ?? null) : null,
        },
      };
    });
  }

  override async findById(
    context: OrcaDatabaseContext,
    id: string,
  ): Promise<Warehouse | null> {
    return this.db.withOrcaActor(context, async (tx) => {
      const record = await tx.warehouse.findFirst({
        where: { ownershipScope: OwnershipScope.PLATFORM, id, deletedAt: null },
      });
      return record ? this.toWarehouse(record) : null;
    });
  }

  override async update(
    context: OrcaDatabaseContext,
    command: UpdateWarehouseCommand,
  ): Promise<Warehouse | null> {
    return this.db.withOrcaActor(context, async (tx) => {
      await this.lock(tx, command.id);
      const existing = await tx.warehouse.findFirst({
        where: {
          ownershipScope: OwnershipScope.PLATFORM,
          id: command.id,
          deletedAt: null,
        },
      });
      if (!existing) return null;
      this.checkVersion(existing.version, command.expectedVersion);
      if (
        command.workingDays !== undefined ||
        command.closedDates !== undefined
      ) {
        const days = command.workingDays ?? existing.workingDays;
        const dates = command.closedDates ?? existing.closedDates;
        if (
          days.length < 1 ||
          days.length > 7 ||
          new Set(days).size !== days.length ||
          days.some((day) => !Number.isInteger(day) || day < 1 || day > 7) ||
          dates.length > 366 ||
          new Set(dates).size !== dates.length ||
          dates.some(
            (date) =>
              !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date) ||
              !Number.isFinite(Date.parse(date)) ||
              new Date(date).toISOString().slice(0, 10) !== date,
          )
        )
          throw warehouseConflict('INVALID_CALENDAR');
      }
      this.checkHours(
        command.operatingStartMinute ?? existing.operatingStartMinute,
        command.operatingEndMinute ?? existing.operatingEndMinute,
        command.cutoffMinute ?? existing.cutoffMinute,
      );

      const record = await tx.warehouse.update({
        where: { id: command.id },
        data: {
          version: { increment: 1 },
          workingDays: command.workingDays,
          closedDates: command.closedDates,
          timeZone: command.timeZone,
          cutoffMinute: command.cutoffMinute,
          operatingStartMinute: command.operatingStartMinute,
          operatingEndMinute: command.operatingEndMinute,
          ...(command.name !== undefined ? { name: command.name } : {}),
          ...(command.address !== undefined
            ? { address: command.address }
            : {}),
          ...(command.provinceCode !== undefined
            ? { provinceCode: command.provinceCode }
            : {}),
          ...(command.districtCode !== undefined
            ? { districtCode: command.districtCode }
            : {}),
          ...(command.wardCode !== undefined
            ? { wardCode: command.wardCode }
            : {}),
          ...(command.latitude !== undefined
            ? { latitude: command.latitude }
            : {}),
          ...(command.longitude !== undefined
            ? { longitude: command.longitude }
            : {}),
          ...(command.dailyCapacity !== undefined
            ? { dailyCapacity: command.dailyCapacity }
            : {}),
          ...(command.contactName !== undefined
            ? { contactName: command.contactName }
            : {}),
          ...(command.contactPhone !== undefined
            ? { contactPhone: command.contactPhone }
            : {}),
          ...(command.contactEmail !== undefined
            ? { contactEmail: command.contactEmail }
            : {}),
        },
      });

      return this.toWarehouse(record);
    });
  }

  override async setStatus(
    context: OrcaDatabaseContext,
    command: SetWarehouseStatusCommand,
  ): Promise<Warehouse | null> {
    return this.db.withOrcaActor(context, async (tx) => {
      await this.lock(tx, command.id);
      const existing = await tx.warehouse.findFirst({
        where: {
          ownershipScope: OwnershipScope.PLATFORM,
          id: command.id,
          deletedAt: null,
        },
      });
      if (!existing) return null;
      if (existing.status === command.status) return this.toWarehouse(existing);
      this.checkVersion(existing.version, command.expectedVersion);
      if (command.status === 'INACTIVE') {
        const counts = await this.counts(tx, command.id);
        if (
          counts.stockUnits > 0 ||
          counts.openTasks > 0 ||
          counts.openWaves > 0
        )
          throw warehouseConflict('IN_USE');
      }
      const record = await tx.warehouse.update({
        where: { id: command.id },
        data: {
          status: command.status,
          statusReason: command.reason,
          version: { increment: 1 },
        },
      });

      return this.toWarehouse(record);
    });
  }

  private async lock(tx: Prisma.TransactionClient, id: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM warehouses WHERE id=${id}::uuid FOR UPDATE`;
  }
  private checkVersion(actual: number, expected: number): void {
    if (actual !== expected) throw warehouseConflict('STALE');
  }
  private checkHours(start: number, end: number, cutoff: number): void {
    if (end <= start || cutoff < start || cutoff >= end)
      throw warehouseConflict('INVALID_HOURS');
  }
  private async counts(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<WarehouseOutstanding> {
    const rows = await tx.$queryRaw<
      WarehouseOutstanding[]
    >`SELECT * FROM orca_warehouse_outstanding(${id}::uuid)`;
    if (!rows[0]) throw warehouseConflict('NOT_FOUND');
    return rows[0];
  }
  override outstanding(
    context: OrcaDatabaseContext,
    id: string,
  ): Promise<WarehouseOutstanding> {
    return this.db.withOrcaActor(context, (tx) => this.counts(tx, id));
  }
  override downtime(
    context: OrcaDatabaseContext,
    id: string,
  ): Promise<readonly WarehouseDowntime[]> {
    return this.db.withOrcaActor(context, async (tx) => {
      const warehouse = await tx.warehouse.findFirst({
        where: { id, ownershipScope: 'PLATFORM', deletedAt: null },
      });
      if (!warehouse) throw warehouseConflict('NOT_FOUND');
      return tx.warehouseBlackout.findMany({
        where: { warehouseId: id, ownershipScope: 'PLATFORM' },
        orderBy: { startAt: 'desc' },
        take: 100,
        select: {
          id: true,
          warehouseId: true,
          startAt: true,
          endAt: true,
          reason: true,
          operationKey: true,
        },
      });
    });
  }
  override async schedule(
    context: OrcaDatabaseContext,
    id: string,
    command: ScheduleDowntimeCommand,
  ): Promise<WarehouseDowntime> {
    if (command.endAt <= command.startAt)
      throw warehouseConflict('INVALID_INTERVAL');
    return this.db.withOrcaActor(context, async (tx) => {
      await this.lock(tx, id);
      const warehouse = await tx.warehouse.findFirst({
        where: { id, ownershipScope: 'PLATFORM', deletedAt: null },
      });
      if (!warehouse) throw warehouseConflict('NOT_FOUND');
      const existing = await tx.warehouseBlackout.findFirst({
        where: { warehouseId: id, operationKey: command.operationKey },
      });
      if (existing) {
        if (
          existing.startAt.getTime() !== command.startAt.getTime() ||
          existing.endAt.getTime() !== command.endAt.getTime() ||
          existing.reason !== command.reason
        )
          throw warehouseConflict('RETRY_CONFLICT');
        return existing;
      }
      this.checkVersion(warehouse.version, command.expectedVersion);
      if (warehouse.status !== 'ACTIVE') throw warehouseConflict('INACTIVE');
      const created = await tx.warehouseBlackout.create({
        data: {
          warehouseId: id,
          ownershipScope: 'PLATFORM',
          tenantId: null,
          startAt: command.startAt,
          endAt: command.endAt,
          reason: command.reason,
          operationKey: command.operationKey,
        },
      });
      await tx.warehouse.update({
        where: { id },
        data: { version: { increment: 1 } },
      });
      return {
        id: created.id,
        warehouseId: id,
        startAt: created.startAt,
        endAt: created.endAt,
        reason: created.reason,
        operationKey: created.operationKey,
      };
    });
  }
  private toWarehouse(record: WarehouseRecord): Warehouse {
    return {
      region: record.region,
      timeZone: record.timeZone,
      cutoffMinute: record.cutoffMinute,
      operatingStartMinute: record.operatingStartMinute,
      operatingEndMinute: record.operatingEndMinute,
      version: record.version,
      id: record.id,
      tenantId: record.tenantId,
      code: record.code,
      name: record.name,
      address: record.address,
      provinceCode: record.provinceCode,
      districtCode: record.districtCode,
      wardCode: record.wardCode,
      latitude: record.latitude,
      longitude: record.longitude,
      dailyCapacity: record.dailyCapacity,
      priority: record.priority,
      status: record.status,
      contactName: record.contactName,
      contactPhone: record.contactPhone,
      contactEmail: record.contactEmail,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}

function warehouseConflict(reason: string): ApplicationError {
  return new ApplicationError({
    category:
      reason === 'NOT_FOUND'
        ? 'NOT_FOUND'
        : reason.startsWith('INVALID')
          ? 'VALIDATION'
          : 'CONFLICT',
    code: `WAREHOUSE.${reason}`,
    message: `Warehouse operation rejected: ${reason}.`,
    messageKey: `warehouse.operation${reason}`,
  });
}
