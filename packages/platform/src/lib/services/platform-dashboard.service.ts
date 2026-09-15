import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@smartchain/db';

import type {
  CarrierStatsDto,
  RecentTenantDto,
  SystemDashboardOverviewResponseDto,
  SystemHealthStatsDto,
  TenantStatsDto,
  UserStatsDto,
} from '../dto/dashboard-overview.dto';

@Injectable()
export class PlatformDashboardService {
  private readonly logger = new Logger(PlatformDashboardService.name);

  constructor(private readonly prisma: PrismaService) {}

  async getSystemOverview(): Promise<SystemDashboardOverviewResponseDto> {
    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [tenants, users, carriers, health, recentTenants] = await Promise.all(
      [
        this.getTenantStats(sevenDaysAgo, thirtyDaysAgo),
        this.getUserStats(),
        this.getCarrierStats(),
        this.getSystemHealth(),
        this.getRecentTenants(),
      ],
    );

    return {
      tenants,
      users,
      carriers,
      health,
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
      const totalUsers = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.is_platform_admin', 'true', true)`;
        return tx.user.count({ where: { deletedAt: null } });
      });

      return { totalUsers };
    } catch (error) {
      this.logger.debug(
        `Failed to query total users via is_platform_admin: ${error}`,
      );
      return { totalUsers: 0 };
    }
  }

  private async getCarrierStats(): Promise<CarrierStatsDto> {
    const [
      totalCarriers,
      activeCarriers,
      activeEndpointsCount,
      activeServicesCount,
      totalConnectedTenants,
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
      this.prisma.tenantCarrierCredential
        .count({
          where: { deletedAt: null, status: 'CONNECTED' },
        })
        .catch(() => 0),
    ]);

    return {
      totalCarriers,
      activeCarriers,
      activeEndpointsCount,
      activeServicesCount,
      totalConnectedTenants,
    };
  }

  private async getSystemHealth(): Promise<SystemHealthStatsDto> {
    const checkedAt = new Date().toISOString();
    const uptimeSeconds = Math.round(process.uptime() * 100) / 100;

    let dbStatus: 'UP' | 'DOWN' = 'UP';
    let dbLatencyMs = 0;

    const start = performance.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      dbLatencyMs = Math.round((performance.now() - start) * 100) / 100;
    } catch (error) {
      this.logger.error(`Database health probe failed: ${error}`);
      dbStatus = 'DOWN';
      dbLatencyMs = Math.round((performance.now() - start) * 100) / 100;
    }

    const overallStatus: 'HEALTHY' | 'DEGRADED' | 'UNHEALTHY' =
      dbStatus === 'UP' ? 'HEALTHY' : 'UNHEALTHY';

    return {
      overallStatus,
      database: {
        status: dbStatus,
        latencyMs: dbLatencyMs,
      },
      uptimeSeconds,
      checkedAt,
    };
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
