import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@smartchain/db';

import {
  carrierAlreadyConfigured,
  carrierCredentialNotFound,
} from '../domain/carrier-credential.errors';
import {
  CarrierCredentialRepository,
  type CarrierCredentialListFilters,
  type CarrierCredentialRecord,
  type CarrierSummaryRecord,
  type CreateCarrierCredentialRecord,
  type UpdateCarrierCredentialRecord,
} from '../ports/carrier-credential.repository';

const CARRIER_SELECT = {
  id: true,
  code: true,
  name: true,
  logoUrl: true,
  isActive: true,
  deletedAt: true,
} as const;

@Injectable()
export class PrismaCarrierCredentialRepository extends CarrierCredentialRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  override async findActiveCarrier(
    carrierId: string,
  ): Promise<CarrierSummaryRecord | null> {
    return this.prisma.carrier.findFirst({
      where: { id: carrierId, isActive: true, deletedAt: null },
      select: CARRIER_SELECT,
    });
  }

  override async findActiveCarriers(): Promise<
    readonly CarrierSummaryRecord[]
  > {
    return this.prisma.carrier.findMany({
      where: { isActive: true, deletedAt: null },
      orderBy: { name: 'asc' },
      select: CARRIER_SELECT,
    });
  }

  override async findById(
    tenantId: string,
    id: string,
  ): Promise<CarrierCredentialRecord | null> {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.tenantCarrierCredential.findFirst({
        where: { id, tenantId, deletedAt: null },
        include: { carrier: { select: CARRIER_SELECT } },
      }),
    );
  }

  override async findByCarrierAndEnv(
    tenantId: string,
    carrierId: string,
    environment: CarrierCredentialListFilters['environment'],
  ): Promise<CarrierCredentialRecord | null> {
    if (!environment) {
      return null;
    }
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.tenantCarrierCredential.findFirst({
        where: { tenantId, carrierId, environment, deletedAt: null },
        include: { carrier: { select: CARRIER_SELECT } },
      }),
    );
  }

  override async findAll(
    tenantId: string,
    filters?: CarrierCredentialListFilters,
  ): Promise<readonly CarrierCredentialRecord[]> {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.tenantCarrierCredential.findMany({
        where: {
          tenantId,
          deletedAt: null,
          ...(filters?.carrierId ? { carrierId: filters.carrierId } : {}),
          ...(filters?.environment ? { environment: filters.environment } : {}),
          ...(filters?.status ? { status: filters.status } : {}),
        },
        include: { carrier: { select: CARRIER_SELECT } },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }

  override async create(
    data: CreateCarrierCredentialRecord,
  ): Promise<CarrierCredentialRecord> {
    try {
      return await this.prisma.withTenant(data.tenantId, (tx) =>
        tx.tenantCarrierCredential.create({
          data: {
            tenantId: data.tenantId,
            carrierId: data.carrierId,
            name: data.name,
            environment: data.environment,
            authType: data.authType,
            encryptedCredentials:
              data.encryptedCredentials as unknown as Prisma.InputJsonValue,
            maskedPreview: data.maskedPreview,
            status: data.status ?? 'UNVERIFIED',
            lastPingAt: data.lastPingAt,
            lastPingMessage: data.lastPingMessage,
          },
          include: { carrier: { select: CARRIER_SELECT } },
        }),
      );
    } catch (error: unknown) {
      throw mapPrismaError(error);
    }
  }

  override async update(
    tenantId: string,
    id: string,
    data: UpdateCarrierCredentialRecord,
  ): Promise<CarrierCredentialRecord> {
    try {
      return await this.prisma.withTenant(tenantId, (tx) =>
        tx.tenantCarrierCredential.update({
          where: { id },
          data: toPrismaUpdate(data),
          include: { carrier: { select: CARRIER_SELECT } },
        }),
      );
    } catch (error: unknown) {
      throw mapPrismaError(error);
    }
  }

  override async softDelete(tenantId: string, id: string): Promise<void> {
    try {
      await this.prisma.withTenant(tenantId, (tx) =>
        tx.tenantCarrierCredential.update({
          where: { id },
          data: { deletedAt: new Date() },
        }),
      );
    } catch (error: unknown) {
      throw mapPrismaError(error);
    }
  }

  override async updatePingResult(
    tenantId: string,
    id: string,
    data: {
      readonly status: UpdateCarrierCredentialRecord['status'];
      readonly lastPingAt: Date;
      readonly lastPingMessage: string;
    },
  ): Promise<void> {
    if (!data.status) {
      return;
    }
    try {
      await this.prisma.withTenant(tenantId, (tx) =>
        tx.tenantCarrierCredential.update({
          where: { id },
          data: {
            status: data.status,
            lastPingAt: data.lastPingAt,
            lastPingMessage: data.lastPingMessage,
          },
        }),
      );
    } catch (error: unknown) {
      throw mapPrismaError(error);
    }
  }
}

function toPrismaUpdate(
  data: UpdateCarrierCredentialRecord,
): Prisma.TenantCarrierCredentialUpdateInput {
  return {
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.environment !== undefined
      ? { environment: data.environment }
      : {}),
    ...(data.encryptedCredentials !== undefined
      ? {
          encryptedCredentials:
            data.encryptedCredentials as unknown as Prisma.InputJsonValue,
        }
      : {}),
    ...(data.maskedPreview !== undefined
      ? { maskedPreview: data.maskedPreview }
      : {}),
    ...(data.status !== undefined ? { status: data.status } : {}),
    ...(data.lastPingAt !== undefined ? { lastPingAt: data.lastPingAt } : {}),
    ...(data.lastPingMessage !== undefined
      ? { lastPingMessage: data.lastPingMessage }
      : {}),
  };
}

function mapPrismaError(error: unknown): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2025') {
      return carrierCredentialNotFound();
    }
    if (error.code === 'P2002') {
      return carrierAlreadyConfigured();
    }
  }
  return error;
}
