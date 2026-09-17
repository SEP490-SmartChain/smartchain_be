import { Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '@smartchain/db';
import {
  CARRIER_HEALTH_STALE_THRESHOLD_MS,
  getCarrierHealthKey,
  type CursorPaginatedData,
} from '@smartchain/shared';
import Redis from 'ioredis';

import type { CarrierListQueryDto } from '../dto/carrier-query.dto';
import type {
  CarrierDetailResponseDto,
  CarrierSummaryResponseDto,
} from '../dto/carrier-response.dto';

interface CarrierHealthInfo {
  healthStatus: 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'UNKNOWN' | 'STALE';
  lastHealthCheckAt: string | null;
  latencyMs: number | null;
}

@Injectable()
export class CarrierManagementRepository implements OnModuleDestroy {
  private readonly redis: Redis | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly configService?: ConfigService,
  ) {
    const redisUrl = this.configService?.get<string>('REDIS_URL');
    if (redisUrl) {
      try {
        this.redis = new Redis(redisUrl, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableReadyCheck: false,
          connectTimeout: 2000,
        });
      } catch {
        this.redis = null;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.quit();
      } catch {
        // Ignored on teardown
      }
    }
  }

  private parseCarrierHealth(rawData: string | null): CarrierHealthInfo {
    if (!rawData) {
      return {
        healthStatus: 'UNKNOWN',
        lastHealthCheckAt: null,
        latencyMs: null,
      };
    }

    try {
      const parsed = JSON.parse(rawData) as {
        status?: 'HEALTHY' | 'DEGRADED' | 'DOWN';
        lastCheck?: string;
        latencyMs?: number;
      };

      const lastHealthCheckAt = parsed.lastCheck ?? null;
      const latencyMs =
        typeof parsed.latencyMs === 'number' ? parsed.latencyMs : null;

      let healthStatus: 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'UNKNOWN' | 'STALE' =
        parsed.status && ['HEALTHY', 'DEGRADED', 'DOWN'].includes(parsed.status)
          ? parsed.status
          : 'UNKNOWN';

      if (lastHealthCheckAt) {
        const lastCheckTime = new Date(lastHealthCheckAt).getTime();
        if (
          Number.isFinite(lastCheckTime) &&
          Date.now() - lastCheckTime > CARRIER_HEALTH_STALE_THRESHOLD_MS
        ) {
          healthStatus = 'STALE';
        }
      }

      return {
        healthStatus,
        lastHealthCheckAt,
        latencyMs,
      };
    } catch {
      return {
        healthStatus: 'UNKNOWN',
        lastHealthCheckAt: null,
        latencyMs: null,
      };
    }
  }

  private async batchGetCarrierHealth(
    carrierIds: string[],
  ): Promise<Map<string, CarrierHealthInfo>> {
    const result = new Map<string, CarrierHealthInfo>();
    if (carrierIds.length === 0) return result;

    if (!this.redis) {
      for (const id of carrierIds) {
        result.set(id, this.parseCarrierHealth(null));
      }
      return result;
    }

    try {
      const keys = carrierIds.map((id) => getCarrierHealthKey(id));
      const rawValues = await this.redis.mget(...keys);
      carrierIds.forEach((id, idx) => {
        result.set(id, this.parseCarrierHealth(rawValues[idx] ?? null));
      });
      return result;
    } catch {
      for (const id of carrierIds) {
        result.set(id, this.parseCarrierHealth(null));
      }
      return result;
    }
  }

  private async getCarrierHealth(
    carrierId: string,
  ): Promise<CarrierHealthInfo> {
    if (!this.redis) {
      return this.parseCarrierHealth(null);
    }
    try {
      const raw = await this.redis.get(getCarrierHealthKey(carrierId));
      return this.parseCarrierHealth(raw);
    } catch {
      return this.parseCarrierHealth(null);
    }
  }

  async setCarrierHealth(
    carrierId: string,
    health: {
      status: 'HEALTHY' | 'DEGRADED' | 'DOWN';
      latencyMs?: number;
      lastCheck?: string;
    },
    ttlSeconds = 86400,
  ): Promise<void> {
    if (!this.redis) return;
    const payload = {
      status: health.status,
      latencyMs: typeof health.latencyMs === 'number' ? health.latencyMs : 0,
      lastCheck: health.lastCheck ?? new Date().toISOString(),
    };
    await this.redis.set(
      getCarrierHealthKey(carrierId),
      JSON.stringify(payload),
      'EX',
      ttlSeconds,
    );
  }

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
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'asc' }],
      include: {
        _count: {
          select: {
            endpoints: { where: { deletedAt: null } },
            services: { where: { deletedAt: null } },
          },
        },
      },
    });

    const hasMore = carriers.length > query.limit;
    const items = hasMore ? carriers.slice(0, query.limit) : carriers;
    const lastItem = items[items.length - 1];
    const nextCursor = hasMore && lastItem ? lastItem.id : null;

    const carrierIds = items.map((c) => c.id);
    const connectedMap = new Map<string, number>();

    if (carrierIds.length > 0) {
      try {
        const credentials = await this.prisma.withPlatformAdmin(async (tx) => {
          return tx.tenantCarrierCredential.groupBy({
            by: ['carrierId', 'tenantId'],
            where: {
              carrierId: { in: carrierIds },
              status: 'CONNECTED',
              deletedAt: null,
            },
          });
        });

        for (const row of credentials) {
          connectedMap.set(
            row.carrierId,
            (connectedMap.get(row.carrierId) ?? 0) + 1,
          );
        }
      } catch {
        // Fallback to 0 if query fails under edge condition
      }
    }

    const healthMap = await this.batchGetCarrierHealth(carrierIds);

    return {
      items: items.map((c) => {
        const health = healthMap.get(c.id) ?? this.parseCarrierHealth(null);
        return {
          id: c.id,
          code: c.code,
          name: c.name,
          logoUrl: c.logoUrl,
          isActive: c.isActive,
          endpointsCount: c._count.endpoints,
          servicesCount: c._count.services,
          connectedTenantsCount: connectedMap.get(c.id) ?? 0,
          healthStatus: health.healthStatus,
          lastHealthCheckAt: health.lastHealthCheckAt,
          latencyMs: health.latencyMs,
          createdAt: c.createdAt.toISOString(),
          updatedAt: c.updatedAt.toISOString(),
        };
      }),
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

    let connectedTenantsCount = 0;
    try {
      const groups = await this.prisma.withPlatformAdmin(async (tx) => {
        return tx.tenantCarrierCredential.groupBy({
          by: ['tenantId'],
          where: {
            carrierId: carrier.id,
            status: 'CONNECTED',
            deletedAt: null,
          },
        });
      });
      connectedTenantsCount = groups.length;
    } catch {
      connectedTenantsCount = 0;
    }

    const health = await this.getCarrierHealth(carrier.id);

    return {
      id: carrier.id,
      code: carrier.code,
      name: carrier.name,
      logoUrl: carrier.logoUrl,
      isActive: carrier.isActive,
      endpointsCount: carrier._count.endpoints,
      servicesCount: carrier._count.services,
      connectedTenantsCount,
      healthStatus: health.healthStatus,
      lastHealthCheckAt: health.lastHealthCheckAt,
      latencyMs: health.latencyMs,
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
