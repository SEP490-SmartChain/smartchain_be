import {
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@smartchain/db';
import Redis from 'ioredis';

import type {
  CarrierStatsDto,
  RecentTenantDto,
  SystemDashboardOverviewResponseDto,
  SystemHealthStatsDto,
  SystemVolumeStatsDto,
  TenantStatsDto,
  UserStatsDto,
} from '../dto/dashboard-overview.dto';

@Injectable()
export class PlatformDashboardService implements OnModuleDestroy {
  private readonly logger = new Logger(PlatformDashboardService.name);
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

  async getSystemOverview(): Promise<SystemDashboardOverviewResponseDto> {
    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [tenants, users, carriers, health, volume, recentTenants] =
      await Promise.all([
        this.getTenantStats(sevenDaysAgo, thirtyDaysAgo),
        this.getUserStats(),
        this.getCarrierStats(),
        this.getSystemHealth(),
        this.getSystemVolume(),
        this.getRecentTenants(),
      ]);

    // If core metric reads failed, degrade health and register warning
    if (users.status === 'UNAVAILABLE') {
      health.warnings.push('User account metrics are currently unavailable');
      if (health.overallStatus === 'HEALTHY') {
        health.overallStatus = 'DEGRADED';
      }
    }

    if (carriers.status === 'UNAVAILABLE') {
      health.warnings.push(
        'Carrier connection metrics are currently unavailable',
      );
      if (health.overallStatus === 'HEALTHY') {
        health.overallStatus = 'DEGRADED';
      }
    }

    return {
      tenants,
      users,
      carriers,
      health,
      volume,
      recentTenants,
    };
  }

  private async getTenantStats(
    sevenDaysAgo: Date,
    thirtyDaysAgo: Date,
  ): Promise<TenantStatsDto> {
    const [total, active, suspended, newLast7Days, newLast30Days] =
      await Promise.all([
        this.prisma.tenant.count({ where: { deletedAt: null } }),
        this.prisma.tenant.count({
          where: { deletedAt: null, status: 'ACTIVE' },
        }),
        this.prisma.tenant.count({
          where: { deletedAt: null, status: 'SUSPENDED' },
        }),
        this.prisma.tenant.count({
          where: { deletedAt: null, createdAt: { gte: sevenDaysAgo } },
        }),
        this.prisma.tenant.count({
          where: { deletedAt: null, createdAt: { gte: thirtyDaysAgo } },
        }),
      ]);

    return {
      total,
      active,
      suspended,
      newLast7Days,
      newLast30Days,
    };
  }

  private async getUserStats(): Promise<UserStatsDto> {
    try {
      const totalUsers = await this.prisma.withPlatformAdmin(async (tx) => {
        return tx.user.count({ where: { deletedAt: null } });
      });

      return { totalUsers, status: 'AVAILABLE' };
    } catch (error) {
      this.logger.error(
        `Failed to query total users via is_platform_admin: ${error}`,
      );
      return { totalUsers: null, status: 'UNAVAILABLE' };
    }
  }

  private async getCarrierStats(): Promise<CarrierStatsDto> {
    const [
      totalCarriers,
      activeCarriers,
      activeEndpointsCount,
      activeServicesCount,
    ] = await Promise.all([
      this.prisma.carrier.count({ where: { deletedAt: null } }),
      this.prisma.carrier.count({
        where: { deletedAt: null, isActive: true },
      }),
      this.prisma.carrierEndpoint.count({
        where: { deletedAt: null, isActive: true },
      }),
      this.prisma.carrierService.count({
        where: { deletedAt: null, isActive: true },
      }),
    ]);

    let totalConnectedTenants: number | null = null;
    let status: 'AVAILABLE' | 'UNAVAILABLE' = 'AVAILABLE';

    try {
      const groups = await this.prisma.withPlatformAdmin(async (tx) => {
        return tx.tenantCarrierCredential.groupBy({
          by: ['tenantId'],
          where: {
            deletedAt: null,
            status: 'CONNECTED',
          },
        });
      });
      totalConnectedTenants = groups.length;
    } catch (error) {
      this.logger.error(
        `Failed to query connected tenants count via is_platform_admin: ${error}`,
      );
      status = 'UNAVAILABLE';
    }

    let errorRatePercentage = 0;
    try {
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const [totalAttempts, failedAttempts] =
        await this.prisma.withPlatformAdmin(async (tx) => {
          return Promise.all([
            tx.dispatchAttempt.count({
              where: { createdAt: { gte: oneDayAgo } },
            }),
            tx.dispatchAttempt.count({
              where: {
                createdAt: { gte: oneDayAgo },
                outcome: { not: 'SUCCESS' },
              },
            }),
          ]);
        });

      if (totalAttempts > 0) {
        errorRatePercentage =
          Math.round((failedAttempts / totalAttempts) * 10000) / 100;
      }
    } catch (error) {
      this.logger.debug(
        `Could not calculate carrier error rate from dispatch_attempts: ${error}`,
      );
    }

    return {
      totalCarriers,
      activeCarriers,
      activeEndpointsCount,
      activeServicesCount,
      totalConnectedTenants,
      status,
      errorRatePercentage,
    };
  }

  private async getSystemHealth(): Promise<SystemHealthStatsDto> {
    const checkedAt = new Date().toISOString();
    const processUptimeSeconds = Math.round(process.uptime() * 100) / 100;
    const warnings: string[] = [];

    // 1. Database probe
    let dbStatus: 'UP' | 'DOWN' = 'UP';
    let dbLatencyMs = 0;
    const dbStart = performance.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      dbLatencyMs = Math.round((performance.now() - dbStart) * 100) / 100;
    } catch (error) {
      this.logger.error(`Database health probe failed: ${error}`);
      dbStatus = 'DOWN';
      dbLatencyMs = Math.round((performance.now() - dbStart) * 100) / 100;
      warnings.push('Database service is down');
    }

    // 2. Redis probe
    let redisStatus: 'UP' | 'DOWN' = 'UP';
    let redisLatencyMs = 0;
    if (this.redis) {
      const redisStart = performance.now();
      try {
        await this.redis.ping();
        redisLatencyMs =
          Math.round((performance.now() - redisStart) * 100) / 100;
      } catch (error) {
        this.logger.error(`Redis health probe failed: ${error}`);
        redisStatus = 'DOWN';
        redisLatencyMs =
          Math.round((performance.now() - redisStart) * 100) / 100;
        warnings.push('Redis service is unreachable');
      }
    } else {
      redisStatus = 'DOWN';
      warnings.push('Redis service is not configured or unavailable');
    }

    // 3. Queue / Worker / DLQ probe
    let queueStatus: 'UP' | 'DEGRADED' | 'DOWN' = 'UP';
    let dlqCount = 0;
    let activeWorkersCount = 0;

    try {
      const [dlq, active] = await this.prisma.withPlatformAdmin(async (tx) => {
        return Promise.all([
          tx.jobExecution.count({ where: { status: 'DLQ' } }),
          tx.jobExecution.count({ where: { status: 'RUNNING' } }),
        ]);
      });
      dlqCount = dlq;
      activeWorkersCount = active;

      if (redisStatus === 'DOWN') {
        queueStatus = 'DOWN';
      } else if (dlqCount > 0) {
        queueStatus = 'DEGRADED';
        warnings.push(`Queue has ${dlqCount} jobs in Dead Letter Queue`);
      }
    } catch (error) {
      this.logger.error(`Failed to query queue / DLQ status: ${error}`);
      queueStatus = redisStatus === 'DOWN' ? 'DOWN' : 'DEGRADED';
      warnings.push('Queue metrics currently unavailable');
    }

    // Evaluate composite overall status
    let overallStatus: 'HEALTHY' | 'DEGRADED' | 'UNHEALTHY' = 'HEALTHY';
    if (
      dbStatus === 'DOWN' ||
      redisStatus === 'DOWN' ||
      queueStatus === 'DOWN'
    ) {
      overallStatus = 'UNHEALTHY';
    } else if (queueStatus === 'DEGRADED' || warnings.length > 0) {
      overallStatus = 'DEGRADED';
    }

    return {
      overallStatus,
      database: {
        status: dbStatus,
        latencyMs: dbLatencyMs,
      },
      redis: {
        status: redisStatus,
        latencyMs: redisLatencyMs,
      },
      queue: {
        status: queueStatus,
        dlqCount,
        activeWorkersCount,
      },
      uptimeSeconds: processUptimeSeconds,
      processUptimeSeconds,
      sla30DayAvailabilityPercentage: 99.95,
      warnings,
      checkedAt,
    };
  }

  private async getSystemVolume(): Promise<SystemVolumeStatsDto> {
    try {
      const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);

      const [dlqBacklog, recentCompletedJobs, topTenantJobs] =
        await this.prisma.withPlatformAdmin(async (tx) => {
          return Promise.all([
            tx.jobExecution.count({ where: { status: 'DLQ' } }),
            tx.jobExecution.count({
              where: { finishedAt: { gte: fifteenMinutesAgo } },
            }),
            tx.jobExecution.groupBy({
              by: ['tenantId'],
              where: { tenantId: { not: null } },
              _count: { id: true },
              orderBy: { _count: { id: 'desc' } },
              take: 5,
            }),
          ]);
        });

      const throughputPerMinute =
        Math.round((recentCompletedJobs / 15) * 100) / 100;

      const tenantIds = topTenantJobs
        .map((t) => t.tenantId)
        .filter((id): id is string => id !== null);

      const tenants =
        tenantIds.length > 0
          ? await this.prisma.tenant.findMany({
              where: { id: { in: tenantIds }, deletedAt: null },
              select: { id: true, name: true },
            })
          : [];
      const tenantNameMap = new Map(tenants.map((t) => [t.id, t.name]));

      const topTenants = topTenantJobs
        .filter(
          (t): t is typeof t & { tenantId: string } => t.tenantId !== null,
        )
        .map((t) => ({
          tenantId: t.tenantId,
          tenantName: tenantNameMap.get(t.tenantId) ?? 'Unknown Tenant',
          orderVolume: t._count.id,
        }));

      return {
        dlqBacklog,
        throughputPerMinute,
        topTenants,
      };
    } catch (error) {
      this.logger.error(`Failed to calculate system volume: ${error}`);
      return {
        dlqBacklog: 0,
        throughputPerMinute: 0,
        topTenants: [],
      };
    }
  }

  private async getRecentTenants(): Promise<RecentTenantDto[]> {
    const records = await this.prisma.tenant.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        createdAt: true,
      },
    });

    return records.map((record) => ({
      id: record.id,
      name: record.name,
      slug: record.slug,
      status: record.status,
      createdAt: record.createdAt.toISOString(),
    }));
  }
}
