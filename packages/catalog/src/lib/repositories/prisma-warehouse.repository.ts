import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { type OrcaRlsContext, PrismaService } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import type {
  CreateWarehouseCommand,
  SetWarehouseStatusCommand,
  UpdateWarehouseCommand,
  Warehouse,
  WarehouseListFilter,
  WarehousePage,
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

  override async create(
    command: CreateWarehouseCommand,
    context: OrcaRlsContext,
  ): Promise<Warehouse> {
    const run = async (tx: Prisma.TransactionClient) => {
      const existing = await tx.warehouse.findFirst({
        where: {
          code: command.code,
          ...(command.tenantId === null
            ? { tenantId: null }
            : { tenantId: command.tenantId }),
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

      const record = await tx.warehouse.create({
        data: {
          tenantId: command.tenantId,
          ownershipScope: command.tenantId ? 'LEGACY_TENANT' : 'PLATFORM',
          code: command.code,
          name: command.name,
          address: command.address,
          provinceCode: command.provinceCode,
          districtCode: command.districtCode ?? null,
          wardCode: command.wardCode,
          latitude: command.latitude,
          longitude: command.longitude,
          dailyCapacity: command.dailyCapacity,
          priority: command.priority ?? 0,
          contactName: command.contactName,
          contactPhone: command.contactPhone,
          contactEmail: command.contactEmail,
        },
      });

      return this.toWarehouse(record);
    };

    return this.db.withOrcaContext(context, run);
  }

  override async list(
    tenantId: string,
    filter: WarehouseListFilter,
    context: OrcaRlsContext,
  ): Promise<WarehousePage> {
    const run = async (tx: Prisma.TransactionClient) => {
      const records = await tx.warehouse.findMany({
        where: {
          OR: [{ tenantId }, { tenantId: null }],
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
    };

    return this.db.withOrcaContext(context, run);
  }

  override async findById(
    tenantId: string,
    id: string,
    context: OrcaRlsContext,
  ): Promise<Warehouse | null> {
    const run = async (tx: Prisma.TransactionClient) => {
      const record = await tx.warehouse.findFirst({
        where: {
          id,
          OR: [{ tenantId }, { tenantId: null }],
          deletedAt: null,
        },
      });
      return record ? this.toWarehouse(record) : null;
    };

    return this.db.withOrcaContext(context, run);
  }

  override async update(
    command: UpdateWarehouseCommand,
    context: OrcaRlsContext,
  ): Promise<Warehouse | null> {
    const run = async (tx: Prisma.TransactionClient) => {
      const existing = await tx.warehouse.findFirst({
        where: {
          id: command.id,
          ...(command.tenantId !== null ? { tenantId: command.tenantId } : {}),
          deletedAt: null,
        },
      });
      if (!existing) return null;

      const record = await tx.warehouse.update({
        where: { id: command.id },
        data: {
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
    };

    return this.db.withOrcaContext(context, run);
  }

  override async setStatus(
    command: SetWarehouseStatusCommand,
    context: OrcaRlsContext,
  ): Promise<Warehouse | null> {
    const run = async (tx: Prisma.TransactionClient) => {
      const existing = await tx.warehouse.findFirst({
        where: {
          id: command.id,
          ...(command.tenantId !== null ? { tenantId: command.tenantId } : {}),
          deletedAt: null,
        },
      });
      if (!existing) return null;
      if (existing.status === command.status) return this.toWarehouse(existing);

      const record = await tx.warehouse.update({
        where: { id: command.id },
        data: { status: command.status },
      });

      // createMany = INSERT without RETURNING: the producer may write outbox but RLS denies reading it back.
      // PLATFORM warehouses have no seller: ownership comes from the warehouse row, never a fake tenant.
      await tx.outboxEvent.createMany({
        data: [
          {
            tenantId: existing.tenantId,
            ownerScope: existing.tenantId === null ? 'PLATFORM' : 'TENANT',
            warehouseId: existing.id,
            aggregateType: 'warehouse',
            aggregateId: existing.id,
            type: 'warehouse.status_changed',
            payload: {
              beforeStatus: existing.status,
              afterStatus: command.status,
            },
          },
        ],
      });

      return this.toWarehouse(record);
    };

    return this.db.withOrcaContext(context, run);
  }

  private toWarehouse(record: WarehouseRecord): Warehouse {
    return {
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
