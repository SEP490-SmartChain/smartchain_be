import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '@smartchain/db';
import type { CursorPaginatedData } from '@smartchain/shared';

import type { CarrierListQueryDto } from '../dto/carrier-query.dto';
import type {
  CarrierDetailResponseDto,
  CarrierSummaryResponseDto,
} from '../dto/carrier-response.dto';

@Injectable()
export class CarrierManagementRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findPaginatedCarriers(
    query: CarrierListQueryDto,
  ): Promise<CursorPaginatedData<CarrierSummaryResponseDto>> {
    const where: Prisma.CarrierWhereInput = {
      deletedAt: null,
    };

    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }

    if (query.search) {
      const search = query.search.trim();
      if (search.length >= 2) {
        where.OR = [
          { code: { contains: search, mode: 'insensitive' } },
          { name: { contains: search, mode: 'insensitive' } },
        ];
      }
    }

    const carriers = await this.prisma.carrier.findMany({
      where,
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        _count: {
          select: {
            endpoints: { where: { deletedAt: null } },
            services: { where: { deletedAt: null } },
            credentials: { where: { deletedAt: null } },
          },
        },
      },
    });

    const hasMore = carriers.length > query.limit;
    const items = hasMore ? carriers.slice(0, query.limit) : carriers;
    const lastItem = items[items.length - 1];
    const nextCursor = hasMore && lastItem ? lastItem.id : null;

    return {
      items: items.map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        logoUrl: c.logoUrl,
        isActive: c.isActive,
        endpointsCount: c._count.endpoints,
        servicesCount: c._count.services,
        connectedTenantsCount: c._count.credentials,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
      })),
      pagination: {
        limit: query.limit,
        hasNext: hasMore,
        nextCursor,
      },
    };
  }

  async findCarrierById(id: string): Promise<CarrierDetailResponseDto | null> {
    const carrier = await this.prisma.carrier.findFirst({
      where: { id, deletedAt: null },
      include: {
        _count: {
          select: {
            endpoints: { where: { deletedAt: null } },
            services: { where: { deletedAt: null } },
            credentials: { where: { deletedAt: null } },
          },
        },
        endpoints: {
          where: { deletedAt: null },
          orderBy: [{ environment: 'asc' }, { createdAt: 'asc' }],
        },
        services: {
          where: { deletedAt: null },
          orderBy: [{ code: 'asc' }],
        },
      },
    });

    if (!carrier) {
      return null;
    }

    return {
      id: carrier.id,
      code: carrier.code,
      name: carrier.name,
      logoUrl: carrier.logoUrl,
      isActive: carrier.isActive,
      endpointsCount: carrier._count.endpoints,
      servicesCount: carrier._count.services,
      connectedTenantsCount: carrier._count.credentials,
      createdAt: carrier.createdAt.toISOString(),
      updatedAt: carrier.updatedAt.toISOString(),
      endpoints: carrier.endpoints.map((e) => ({
        id: e.id,
        carrierId: e.carrierId,
        environment: e.environment,
        baseUrl: e.baseUrl,
        apiVersion: e.apiVersion,
        isActive: e.isActive,
        createdAt: e.createdAt.toISOString(),
        updatedAt: e.updatedAt.toISOString(),
      })),
      services: carrier.services.map((s) => ({
        id: s.id,
        carrierId: s.carrierId,
        code: s.code,
        name: s.name,
        transportMode: s.transportMode,
        volumetricDivisor: s.volumetricDivisor,
        maxWeightG: s.maxWeightG,
        maxLengthCm: s.maxLengthCm !== null ? Number(s.maxLengthCm) : null,
        maxWidthCm: s.maxWidthCm !== null ? Number(s.maxWidthCm) : null,
        maxHeightCm: s.maxHeightCm !== null ? Number(s.maxHeightCm) : null,
        maxDimensionSumCm:
          s.maxDimensionSumCm !== null ? Number(s.maxDimensionSumCm) : null,
        isActive: s.isActive,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      })),
    };
  }
}
