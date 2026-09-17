import {
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@smartchain/db';
import { WORKER_HEARTBEAT_KEY_PREFIX } from '@smartchain/shared';
import Redis from 'ioredis';

import type {
  CarrierErrorRateDto,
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
        'Carrier connection and error rate metrics are currently unavailable',
      );
      if (health.overallStatus === 'HEALTHY') {
        health.overallStatus = 'DEGRADED';
      }
    }

    if (volume.status === 'UNAVAILABLE') {
      health.warnings.push(
        'Order volume and throughput telemetry metrics are currently unavailable',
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
      activeCarrierList,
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
      this.prisma.carrier.findMany({
        where: { deletedAt: null, isActive: true },
        select: { id: true, code: true, name: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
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

    let carrierErrorRates: CarrierErrorRateDto[] = [];
    let errorRatePercentage: number | null = null;
    try {
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const [totalByCarrier, failedByCarrier] =
        await this.prisma.withPlatformAdmin(async (tx) => {
          return Promise.all([
            tx.dispatchAttempt.groupBy({
              by: ['carrierId'],
              where: { createdAt: { gte: oneDayAgo } },
              _count: { id: true },
            }),
            tx.dispatchAttempt.groupBy({
              by: ['carrierId'],
              where: {
                createdAt: { gte: oneDayAgo },
                outcome: { not: 'SUCCESS' },
              },
              _count: { id: true },
            }),
          ]);
        });

      const totalMap = new Map(
        totalByCarrier.map((r) => [r.carrierId, r._count.id]),
      );
      const failedMap = new Map(
        failedByCarrier.map((r) => [r.carrierId, r._count.id]),
      );

      let grandTotal = 0;
      let grandFailed = 0;

      carrierErrorRates = activeCarrierList.map((carrier) => {
        const total = totalMap.get(carrier.id) ?? 0;
        const failed = failedMap.get(carrier.id) ?? 0;
        grandTotal += total;
        grandFailed += failed;
        const rate =
          total > 0 ? Math.round((failed / total) * 10000) / 100 : null;

        return {
          carrierId: carrier.id,
          carrierCode: carrier.code,
          carrierName: carrier.name,
          totalAttempts: total,
          failedAttempts: failed,
          errorRatePercentage: rate,
        };
      });

      if (grandTotal > 0) {
        errorRatePercentage =
          Math.round((grandFailed / grandTotal) * 10000) / 100;
      } else {
        errorRatePercentage = null;
      }
    } catch (error) {
      this.logger.error(
        `Could not calculate carrier error rate from dispatch_attempts: ${error}`,
      );
      status = 'UNAVAILABLE';
      carrierErrorRates = [];
      errorRatePercentage = null;
    }

    return {
      totalCarriers,
      activeCarriers,
      activeEndpointsCount,
      activeServicesCount,
      totalConnectedTenants,
      status,
      carrierErrorRates,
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

    // 3. Worker heartbeat probe via Redis
    let activeWorkersCount = 0;
    if (this.redis && redisStatus === 'UP') {
      try {
        const workerKeys = await this.redis.keys(
          `${WORKER_HEARTBEAT_KEY_PREFIX}*`,
        );
        activeWorkersCount = workerKeys.length;
      } catch (error) {
        this.logger.error(`Worker heartbeat probe failed: ${error}`);
        activeWorkersCount = 0;
      }
    }

    // 4. Queue / DLQ / active jobs probe
    let queueStatus: 'UP' | 'DEGRADED' | 'DOWN' = 'UP';
    let dlqCount = 0;
    let activeJobsCount = 0;

    try {
      const [dlq, active] = await this.prisma.withPlatformAdmin(async (tx) => {
        return Promise.all([
          tx.jobExecution.count({ where: { status: 'DLQ' } }),
          tx.jobExecution.count({ where: { status: 'RUNNING' } }),
        ]);
      });
      dlqCount = dlq;
      activeJobsCount = active;

      if (redisStatus === 'DOWN') {
        queueStatus = 'DOWN';
      } else if (activeWorkersCount === 0) {
        queueStatus = 'DOWN';
        warnings.push('No active background workers detected');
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

    // 5. Calculate rolling 30-day SLA availability percentage from telemetry
    let sla30DayAvailabilityPercentage: number | null = null;
    if (
      overallStatus !== 'UNHEALTHY' &&
      dbStatus === 'UP' &&
      redisStatus === 'UP'
    ) {
      try {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const [totalAttempts, successAttempts] =
          await this.prisma.withPlatformAdmin(async (tx) => {
            return Promise.all([
              tx.dispatchAttempt.count({
                where: { createdAt: { gte: thirtyDaysAgo } },
              }),
              tx.dispatchAttempt.count({
                where: {
                  createdAt: { gte: thirtyDaysAgo },
                  outcome: 'SUCCESS',
                },
              }),
            ]);
          });

        if (totalAttempts > 0) {
          sla30DayAvailabilityPercentage =
            Math.round((successAttempts / totalAttempts) * 10000) / 100;
        } else {
          sla30DayAvailabilityPercentage = null;
        }
      } catch (error) {
        this.logger.debug(
          `Could not compute 30-day SLA availability from telemetry: ${error}`,
        );
        sla30DayAvailabilityPercentage = null;
      }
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
        activeJobsCount,
      },
      uptimeSeconds: processUptimeSeconds,
      processUptimeSeconds,
      sla30DayAvailabilityPercentage,
      warnings,
      checkedAt,
    };
  }

  private async getSystemVolume(): Promise<SystemVolumeStatsDto> {
    try {
      const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);

      const [dlqBacklog, dailyOrderVolume, recentOrdersCount, topTenantOrders] =
        await this.prisma.withPlatformAdmin(async (tx) => {
          return Promise.all([
            tx.jobExecution.count({ where: { status: 'DLQ' } }),
            tx.order.count({
              where: { createdAt: { gte: twentyFourHoursAgo } },
            }),
            tx.order.count({
              where: { createdAt: { gte: fifteenMinutesAgo } },
            }),
            tx.order.groupBy({
              by: ['tenantId'],
              where: { createdAt: { gte: twentyFourHoursAgo } },
              _count: { id: true },
              orderBy: { _count: { id: 'desc' } },
              take: 5,
            }),
          ]);
        });

      const throughputPerMinute =
        Math.round((recentOrdersCount / 15) * 100) / 100;

      const tenantIds = topTenantOrders.map((t) => t.tenantId);

      const tenants =
        tenantIds.length > 0
          ? await this.prisma.tenant.findMany({
              where: { id: { in: tenantIds }, deletedAt: null },
              select: { id: true, name: true },
            })
          : [];
      const tenantNameMap = new Map(tenants.map((t) => [t.id, t.name]));

      const topTenants = topTenantOrders.map((t) => ({
        tenantId: t.tenantId,
        tenantName: tenantNameMap.get(t.tenantId) ?? 'Unknown Tenant',
        orderVolume: t._count.id,
      }));

      return {
        dlqBacklog,
        dailyOrderVolume,
        throughputPerMinute,
        topTenants,
        status: 'AVAILABLE',
      };
    } catch (error) {
      this.logger.error(`Failed to calculate system volume: ${error}`);
      return {
        dlqBacklog: null,
        dailyOrderVolume: null,
        throughputPerMinute: null,
        topTenants: [],
        status: 'UNAVAILABLE',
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
