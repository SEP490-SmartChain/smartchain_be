import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaPlatformRlsContext } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';
import type { CarrierAccountListQueryDto } from '../dto/carrier-account.dto';

export const carrierAccountProjection = {
  id: true,
  warehouseId: true,
  carrierId: true,
  environment: true,
  authType: true,
  maskedPreview: true,
  pickupMapping: true,
  status: true,
  lastHealthAt: true,
  keyVersion: true,
  createdAt: true,
  updatedAt: true,
  orcaCarrier: { select: { code: true, name: true } },
} satisfies Prisma.CarrierAccountSelect;

export function accountError(
  category:
    | 'NOT_FOUND'
    | 'CONFLICT'
    | 'VALIDATION'
    | 'AUTHORIZATION'
    | 'BUSINESS_RULE',
  code: string,
): ApplicationError {
  return new ApplicationError({
    category,
    code: `CARRIER_ACCOUNT.${code}`,
    message: `Carrier account operation failed (${code}).`,
  });
}

@Injectable()
export class PrismaCarrierAccountRepository {
  constructor(private readonly db: PrismaService) {}

  async warehouses(
    context: OrcaPlatformRlsContext,
    query: CarrierAccountListQueryDto,
  ) {
    return this.db.withOrcaContext(
      { ...context, action: 'warehouse.read' },
      async (tx) => {
        const rows = await tx.warehouse.findMany({
          where: {
            ownershipScope: 'PLATFORM',
            tenantId: null,
            deletedAt: null,
            ...(query.cursor ? { id: { gt: query.cursor } } : {}),
          },
          select: { id: true, code: true, name: true },
          orderBy: { id: 'asc' },
          take: query.limit + 1,
        });
        const items = rows.slice(0, query.limit);
        return {
          items,
          pagination: {
            limit: query.limit,
            hasNext: rows.length > query.limit,
            nextCursor:
              rows.length > query.limit ? (items.at(-1)?.id ?? null) : null,
          },
        };
      },
    );
  }

  async references(
    context: OrcaPlatformRlsContext,
    warehouseId: string,
    carrierId: string,
  ) {
    return this.db.withOrcaContext(
      { ...context, action: 'warehouse.read', warehouseId },
      async (tx) => {
        const warehouse = await tx.warehouse.findFirst({
          where: {
            id: warehouseId,
            ownershipScope: 'PLATFORM',
            tenantId: null,
            deletedAt: null,
          },
        });
        if (!warehouse) throw accountError('NOT_FOUND', 'WAREHOUSE_NOT_FOUND');
        await PrismaService.applyOrcaContext(tx, {
          ...context,
          action: 'carrier.read',
          warehouseId,
        });
        const carrier = await tx.carrier.findFirst({
          where: { id: carrierId, isActive: true },
        });
        if (!carrier) throw accountError('NOT_FOUND', 'CARRIER_NOT_FOUND');
        return carrier;
      },
    );
  }

  async list(
    context: OrcaPlatformRlsContext,
    query: CarrierAccountListQueryDto,
  ) {
    return this.db.withOrcaContext(
      { ...context, action: 'carrier.read' },
      async (tx) => {
        const items = await tx.carrierAccount.findMany({
          where: {
            ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
            ...(query.carrierId ? { carrierId: query.carrierId } : {}),
            ...(query.environment ? { environment: query.environment } : {}),
            ...(query.cursor ? { id: { gt: query.cursor } } : {}),
          },
          select: carrierAccountProjection,
          orderBy: { id: 'asc' },
          take: query.limit + 1,
        });
        const hasMore = items.length > query.limit;
        const data = items.slice(0, query.limit);
        return {
          items: data,
          pagination: {
            limit: query.limit,
            nextCursor: hasMore ? (data.at(-1)?.id ?? null) : null,
            hasNext: hasMore,
          },
        };
      },
    );
  }

  async read(context: OrcaPlatformRlsContext, id: string) {
    return this.db.withOrcaContext(
      { ...context, action: 'carrier.read' },
      async (tx) => {
        const account = await tx.carrierAccount.findFirst({
          where: { id },
          include: { orcaCarrier: { select: { code: true, name: true } } },
        });
        if (!account || account.status === 'REVOKED')
          throw accountError('NOT_FOUND', 'NOT_FOUND');
        return account;
      },
    );
  }

  async create(
    context: OrcaPlatformRlsContext,
    data: Prisma.CarrierAccountUncheckedCreateInput,
  ) {
    try {
      return await this.db.withOrcaContext(
        { ...context, action: 'carrier.create', warehouseId: data.warehouseId },
        (tx) =>
          tx.carrierAccount.create({ data, select: carrierAccountProjection }),
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw accountError('CONFLICT', 'ALREADY_CONFIGURED');
      throw error;
    }
  }

  async update(
    context: OrcaPlatformRlsContext,
    id: string,
    updatedAt: Date,
    data: Prisma.CarrierAccountUpdateManyMutationInput,
  ) {
    return this.db.withOrcaContext(
      { ...context, action: 'carrier.update' },
      async (tx) => {
        const result = await tx.carrierAccount.updateMany({
          where: { id, updatedAt, status: { not: 'REVOKED' } },
          data,
        });
        if (result.count !== 1) throw accountError('CONFLICT', 'STALE_ACCOUNT');
        return tx.carrierAccount.findFirstOrThrow({
          where: { id },
          select: carrierAccountProjection,
        });
      },
    );
  }
}
