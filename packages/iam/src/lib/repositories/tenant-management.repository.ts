import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, TenantStatus } from '@prisma/client';
import { AuditLogSchema, PrismaService } from '@smartchain/db';
import Redis from 'ioredis';
import mongoose from 'mongoose';

import {
  invalidTenantStatusTransition,
  tenantNotFound,
} from '../domain/tenant-management.errors';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SAFE_TENANT_SETTING_KEYS = [
  'COMPANY_PHONE',
  'COMPANY_TAX_ID',
  'SUSPENDED_AT',
  'SUSPENDED_BY_ID',
  'SUSPENDED_BY_EMAIL',
  'SUSPENSION_REASON',
  'SUSPENSION_INTERNAL_NOTE',
  'UNSUSPENDED_AT',
  'UNSUSPENDED_BY_ID',
  'UNSUSPENDED_BY_EMAIL',
  'RESTORATION_REASON',
] as const;

export interface TenantQuotaData {
  readonly ordersUsed: number;
  readonly ordersTotal: number;
  readonly apiCallsUsed: number;
  readonly apiCallsTotal: number;
}

export interface TenantSummaryData {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly status: TenantStatus;
  readonly adminEmail: string | null;
  readonly subscription: {
    readonly planCode: string | null;
    readonly planName: string | null;
    readonly status: string | null;
    readonly startDate: Date | null;
    readonly endDate: Date | null;
  };
  readonly quota: TenantQuotaData;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface TenantDetailData extends TenantSummaryData {
  readonly phone: string | null;
  readonly taxId: string | null;
  readonly suspension: {
    readonly suspendedAt: string;
    readonly suspendedBy: string;
    readonly reason: string;
    readonly internalNote: string | null;
  } | null;
  readonly restoration: {
    readonly unsuspendedAt: string;
    readonly unsuspendedBy: string;
    readonly reason: string;
  } | null;
  readonly aggregates: {
    readonly activeWarehouseCount: number;
    readonly currentMonthOrderCount: number;
    readonly connectedCarrierCount: number;
  };
}

export interface PaginatedTenantsResult {
  readonly items: TenantSummaryData[];
  readonly hasNext: boolean;
  readonly nextCursor: string | null;
}

export interface FindPaginatedTenantsParams {
  readonly cursor?: string;
  readonly limit: number;
  readonly search?: string;
  readonly status?: TenantStatus;
  readonly registeredFrom?: string;
  readonly registeredTo?: string;
  readonly sortBy?: 'createdAt' | 'name' | 'status';
  readonly sortOrder?: 'asc' | 'desc';
}

export interface UpdateTenantStatusParams {
  readonly id: string;
  readonly status: TenantStatus;
  readonly reason: string;
  readonly internalNote?: string;
  readonly actor: {
    readonly id: string;
    readonly email: string;
  };
  readonly context?: {
    readonly requestId?: string;
    readonly ip?: string;
  };
}

@Injectable()
export class TenantManagementRepository implements OnModuleDestroy {
  private readonly logger = new Logger(TenantManagementRepository.name);
  private readonly redis: Redis | null = null;

  constructor(
    private readonly prisma: PrismaService,
    configService: ConfigService,
  ) {
    const redisUrl = configService.get<string>('REDIS_URL');
    if (redisUrl) {
      try {
        this.redis = new Redis(redisUrl, {
          maxRetriesPerRequest: 2,
          enableReadyCheck: false,
          lazyConnect: true,
        });
      } catch (err) {
        this.logger.warn(`Failed to initialize Redis client: ${err}`);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.quit();
      } catch {
        // Ignored
      }
    }
  }

  async findPaginatedTenants(
    params: FindPaginatedTenantsParams,
  ): Promise<PaginatedTenantsResult> {
    const {
      cursor,
      limit,
      search,
      status,
      registeredFrom,
      registeredTo,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = params;

    const isSearchUuid = search ? UUID_REGEX.test(search) : false;

    const createdAtFilter: Prisma.DateTimeFilter = {};
    if (registeredFrom) {
      createdAtFilter.gte = new Date(registeredFrom);
    }
    if (registeredTo) {
      createdAtFilter.lte = new Date(registeredTo);
    }

    const where: Prisma.TenantWhereInput = {
      deletedAt: null,
      ...(status ? { status } : {}),
      ...(registeredFrom || registeredTo ? { createdAt: createdAtFilter } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { slug: { contains: search, mode: 'insensitive' } },
              {
                users: {
                  some: {
                    email: { contains: search, mode: 'insensitive' },
                    deletedAt: null,
                  },
                },
              },
              ...(isSearchUuid ? [{ id: search }] : []),
            ],
          }
        : {}),
    };

    const tenants = await this.prisma.tenant.findMany({
      where,
      take: limit + 1,
      skip: cursor ? 1 : 0,
      cursor: cursor ? { id: cursor } : undefined,
      orderBy: [{ [sortBy]: sortOrder }, { id: sortOrder }],
    });

    const hasNext = tenants.length > limit;
    const pageTenants = hasNext ? tenants.slice(0, -1) : tenants;
    const lastItem = pageTenants[pageTenants.length - 1];
    const nextCursor = hasNext && lastItem ? lastItem.id : null;

    if (pageTenants.length === 0) {
      return {
        items: [],
        hasNext: false,
        nextCursor: null,
      };
    }

    const tenantIds = pageTenants.map((t) => t.id);
    const period = new Date().toISOString().slice(0, 7);

    const [adminUsers, subscriptions, usageCounters] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          tenantId: { in: tenantIds },
          deletedAt: null,
        },
        select: {
          tenantId: true,
          email: true,
          roles: {
            select: {
              role: {
                select: { code: true },
              },
            },
          },
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.tenantSubscription.findMany({
        where: {
          tenantId: { in: tenantIds },
          status: 'ACTIVE',
        },
        include: { plan: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.tenantUsageCounter.findMany({
        where: {
          tenantId: { in: tenantIds },
          period,
        },
      }),
    ]);

    const adminEmailMap = new Map<string, string>();
    for (const u of adminUsers) {
      const isTenantAdmin = u.roles.some((r) => r.role.code === 'TENANT_ADMIN');
      if (isTenantAdmin) {
        adminEmailMap.set(u.tenantId, u.email);
      } else if (!adminEmailMap.has(u.tenantId)) {
        adminEmailMap.set(u.tenantId, u.email);
      }
    }

    const subscriptionMap = new Map<string, (typeof subscriptions)[number]>();
    for (const sub of subscriptions) {
      if (!subscriptionMap.has(sub.tenantId)) {
        subscriptionMap.set(sub.tenantId, sub);
      }
    }

    const fallbackCounterMap = new Map<
      string,
      { orderCount: number; apiCallCount: number }
    >();
    for (const counter of usageCounters) {
      fallbackCounterMap.set(counter.tenantId, {
        orderCount: counter.orderCount,
        apiCallCount: counter.apiCallCount,
      });
    }

    const quotaMap = await this.batchGetRealtimeQuotas(
      tenantIds,
      period,
      fallbackCounterMap,
    );

    const items: TenantSummaryData[] = pageTenants.map((t) => {
      const sub = subscriptionMap.get(t.id);
      const quotaUsage = quotaMap.get(t.id) ?? {
        ordersUsed: 0,
        apiCallsUsed: 0,
      };
      const ordersTotal = sub?.plan?.orderQuota ?? 0;
      const apiCallsTotal = sub?.plan?.apiCallQuota ?? 0;

      return {
        id: t.id,
        name: t.name,
        slug: t.slug,
        status: t.status,
        adminEmail: adminEmailMap.get(t.id) ?? null,
        subscription: {
          planCode: sub?.plan?.code ?? null,
          planName: sub?.plan?.name ?? null,
          status: sub?.status ?? null,
          startDate: sub?.startDate ?? null,
          endDate: sub?.endDate ?? null,
        },
        quota: {
          ordersUsed: quotaUsage.ordersUsed,
          ordersTotal,
          apiCallsUsed: quotaUsage.apiCallsUsed,
          apiCallsTotal,
        },
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      };
    });

    return {
      items,
      hasNext,
      nextCursor,
    };
  }

  async findTenantDetailByIdOrSlug(
    idOrSlug: string,
  ): Promise<TenantDetailData | null> {
    const isUuid = UUID_REGEX.test(idOrSlug);

    const tenant = await this.prisma.tenant.findFirst({
      where: {
        deletedAt: null,
        ...(isUuid
          ? { OR: [{ id: idOrSlug }, { slug: idOrSlug }] }
          : { slug: idOrSlug }),
      },
    });

    if (!tenant) {
      return null;
    }

    const period = new Date().toISOString().slice(0, 7);
    const startOfMonth = new Date();
    startOfMonth.setUTCDate(1);
    startOfMonth.setUTCHours(0, 0, 0, 0);

    return this.prisma.withTenant(tenant.id, async (tx) => {
      const [
        settings,
        activeSub,
        adminUser,
        activeWarehouseCount,
        currentMonthOrderCount,
        connectedCarrierCount,
        usageCounter,
      ] = await Promise.all([
        tx.tenantSetting.findMany({
          where: {
            deletedAt: null,
            key: { in: [...SAFE_TENANT_SETTING_KEYS] },
          },
        }),
        tx.tenantSubscription.findFirst({
          where: { status: 'ACTIVE' },
          include: { plan: true },
          orderBy: { createdAt: 'desc' },
        }),
        tx.user.findFirst({
          where: {
            deletedAt: null,
            roles: {
              some: {
                role: {
                  code: 'TENANT_ADMIN',
                },
              },
            },
          },
          select: { email: true },
          orderBy: { createdAt: 'asc' },
        }),
        tx.warehouse.count({
          where: { deletedAt: null, status: 'ACTIVE' },
        }),
        tx.order.count({
          where: { createdAt: { gte: startOfMonth } },
        }),
        tx.tenantCarrierCredential.count({
          where: { deletedAt: null, status: 'CONNECTED' },
        }),
        tx.tenantUsageCounter.findFirst({
          where: { period },
        }),
      ]);

      const phoneSetting = settings.find((s) => s.key === 'COMPANY_PHONE');
      const taxIdSetting = settings.find((s) => s.key === 'COMPANY_TAX_ID');

      const suspendedAtSetting = settings.find((s) => s.key === 'SUSPENDED_AT');
      const suspendedByEmailSetting = settings.find(
        (s) => s.key === 'SUSPENDED_BY_EMAIL',
      );
      const suspensionReasonSetting = settings.find(
        (s) => s.key === 'SUSPENSION_REASON',
      );
      const suspensionInternalNoteSetting = settings.find(
        (s) => s.key === 'SUSPENSION_INTERNAL_NOTE',
      );

      const unsuspendedAtSetting = settings.find(
        (s) => s.key === 'UNSUSPENDED_AT',
      );
      const unsuspendedByEmailSetting = settings.find(
        (s) => s.key === 'UNSUSPENDED_BY_EMAIL',
      );
      const restorationReasonSetting = settings.find(
        (s) => s.key === 'RESTORATION_REASON',
      );

      const suspension =
        suspendedAtSetting && suspensionReasonSetting
          ? {
              suspendedAt: suspendedAtSetting.value,
              suspendedBy: suspendedByEmailSetting?.value ?? 'System',
              reason: suspensionReasonSetting.value,
              internalNote: suspensionInternalNoteSetting?.value || null,
            }
          : null;

      const restoration =
        unsuspendedAtSetting && restorationReasonSetting
          ? {
              unsuspendedAt: unsuspendedAtSetting.value,
              unsuspendedBy: unsuspendedByEmailSetting?.value ?? 'System',
              reason: restorationReasonSetting.value,
            }
          : null;

      const realtimeUsage = await this.getRealtimeQuota(
        tenant.id,
        period,
        usageCounter?.orderCount ?? 0,
        usageCounter?.apiCallCount ?? 0,
      );

      let fallbackAdminEmail = adminUser?.email ?? null;
      if (!fallbackAdminEmail) {
        const firstUser = await tx.user.findFirst({
          where: { deletedAt: null },
          select: { email: true },
          orderBy: { createdAt: 'asc' },
        });
        fallbackAdminEmail = firstUser?.email ?? null;
      }

      return {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status,
        phone: phoneSetting?.value ?? null,
        taxId: taxIdSetting?.value ?? null,
        adminEmail: fallbackAdminEmail,
        subscription: {
          planCode: activeSub?.plan?.code ?? null,
          planName: activeSub?.plan?.name ?? null,
          status: activeSub?.status ?? null,
          startDate: activeSub?.startDate ?? null,
          endDate: activeSub?.endDate ?? null,
        },
        quota: {
          ordersUsed: realtimeUsage.ordersUsed,
          ordersTotal: activeSub?.plan?.orderQuota ?? 0,
          apiCallsUsed: realtimeUsage.apiCallsUsed,
          apiCallsTotal: activeSub?.plan?.apiCallQuota ?? 0,
        },
        suspension,
        restoration,
        aggregates: {
          activeWarehouseCount,
          currentMonthOrderCount,
          connectedCarrierCount,
        },
        createdAt: tenant.createdAt,
        updatedAt: tenant.updatedAt,
      };
    });
  }

  async updateTenantStatus(
    params: UpdateTenantStatusParams,
  ): Promise<TenantDetailData> {
    const { id, status, reason, internalNote, actor, context } = params;

    const detail = await this.prisma.withTenant(id, async (tx) => {
      const existing = await tx.tenant.findFirst({
        where: { id, deletedAt: null },
      });

      if (!existing) {
        throw tenantNotFound(id);
      }

      if (existing.status === status) {
        throw invalidTenantStatusTransition(existing.status, status);
      }

      const updated = await tx.tenant.update({
        where: { id },
        data: { status },
      });

      const nowIso = new Date().toISOString();

      if (status === 'SUSPENDED') {
        const settingsToUpsert = [
          { key: 'SUSPENDED_AT', value: nowIso },
          { key: 'SUSPENDED_BY_ID', value: actor.id },
          { key: 'SUSPENDED_BY_EMAIL', value: actor.email },
          { key: 'SUSPENSION_REASON', value: reason },
          { key: 'SUSPENSION_INTERNAL_NOTE', value: internalNote ?? '' },
        ];

        for (const item of settingsToUpsert) {
          await tx.tenantSetting.upsert({
            where: { tenantId_key: { tenantId: id, key: item.key } },
            create: { tenantId: id, key: item.key, value: item.value },
            update: { value: item.value, deletedAt: null },
          });
        }

        await tx.refreshToken.updateMany({
          where: { tenantId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      } else if (status === 'ACTIVE') {
        const settingsToUpsert = [
          { key: 'UNSUSPENDED_AT', value: nowIso },
          { key: 'UNSUSPENDED_BY_ID', value: actor.id },
          { key: 'UNSUSPENDED_BY_EMAIL', value: actor.email },
          { key: 'RESTORATION_REASON', value: reason },
        ];

        for (const item of settingsToUpsert) {
          await tx.tenantSetting.upsert({
            where: { tenantId_key: { tenantId: id, key: item.key } },
            create: { tenantId: id, key: item.key, value: item.value },
            update: { value: item.value, deletedAt: null },
          });
        }
      }

      await tx.outboxEvent.create({
        data: {
          tenantId: id,
          aggregateType: 'TENANT',
          aggregateId: id,
          type: status === 'SUSPENDED' ? 'tenant.suspended' : 'tenant.restored',
          payload: {
            tenantId: id,
            oldStatus: existing.status,
            newStatus: status,
            reason,
            internalNote: internalNote ?? null,
            actorId: actor.id,
            actorEmail: actor.email,
            requestId: context?.requestId,
            ip: context?.ip,
            timestamp: nowIso,
          },
          status: 'PENDING',
        },
      });

      return updated;
    });

    await this.invalidateTenantCache(id);
    await this.writeAuditLog({
      tenantId: id,
      userId: actor.id,
      action: status === 'SUSPENDED' ? 'tenant.suspended' : 'tenant.restored',
      before: { status: detail.status === status ? 'SUSPENDED' : 'ACTIVE' },
      after: { status, reason, internalNote: internalNote ?? null },
      ip: context?.ip,
    });

    const refreshedDetail = await this.findTenantDetailByIdOrSlug(id);
    if (!refreshedDetail) {
      throw tenantNotFound(id);
    }
    return refreshedDetail;
  }

  private async getRealtimeQuota(
    tenantId: string,
    period: string,
    fallbackOrderCount: number,
    fallbackApiCallCount: number,
  ): Promise<{ ordersUsed: number; apiCallsUsed: number }> {
    if (this.redis) {
      try {
        const orderKey = `usage:${tenantId}:${period}:orders`;
        const apiCallKey = `usage:${tenantId}:${period}:api_calls`;
        const [orderVal, apiVal] = await this.redis.mget(orderKey, apiCallKey);
        return {
          ordersUsed:
            orderVal !== null && orderVal !== undefined
              ? Number(orderVal)
              : fallbackOrderCount,
          apiCallsUsed:
            apiVal !== null && apiVal !== undefined
              ? Number(apiVal)
              : fallbackApiCallCount,
        };
      } catch {
        // Fallback to database counters
      }
    }
    return {
      ordersUsed: fallbackOrderCount,
      apiCallsUsed: fallbackApiCallCount,
    };
  }

  private async batchGetRealtimeQuotas(
    tenantIds: string[],
    period: string,
    fallbackMap: Map<string, { orderCount: number; apiCallCount: number }>,
  ): Promise<Map<string, { ordersUsed: number; apiCallsUsed: number }>> {
    const result = new Map<
      string,
      { ordersUsed: number; apiCallsUsed: number }
    >();
    if (tenantIds.length === 0) return result;

    if (this.redis) {
      try {
        const keys: string[] = [];
        for (const id of tenantIds) {
          keys.push(
            `usage:${id}:${period}:orders`,
            `usage:${id}:${period}:api_calls`,
          );
        }
        const values = await this.redis.mget(...keys);
        tenantIds.forEach((id, i) => {
          const orderVal = values[i * 2];
          const apiVal = values[i * 2 + 1];
          const fallback = fallbackMap.get(id) ?? {
            orderCount: 0,
            apiCallCount: 0,
          };
          result.set(id, {
            ordersUsed:
              orderVal !== null && orderVal !== undefined
                ? Number(orderVal)
                : fallback.orderCount,
            apiCallsUsed:
              apiVal !== null && apiVal !== undefined
                ? Number(apiVal)
                : fallback.apiCallCount,
          });
        });
        return result;
      } catch {
        // Fallback to DB counters
      }
    }

    for (const id of tenantIds) {
      const fallback = fallbackMap.get(id) ?? {
        orderCount: 0,
        apiCallCount: 0,
      };
      result.set(id, {
        ordersUsed: fallback.orderCount,
        apiCallsUsed: fallback.apiCallCount,
      });
    }
    return result;
  }

  private async invalidateTenantCache(tenantId: string): Promise<void> {
    if (!this.redis) return;
    try {
      const keys = await this.redis.keys(`tenant:${tenantId}:*`);
      if (keys.length > 0) {
        await this.redis.del(...keys);
      }
    } catch (err) {
      this.logger.warn(
        `Failed to invalidate Redis cache for tenant ${tenantId}: ${err}`,
      );
    }
  }

  private async writeAuditLog(params: {
    readonly tenantId: string;
    readonly userId: string;
    readonly action: string;
    readonly before: Record<string, unknown>;
    readonly after: Record<string, unknown>;
    readonly ip?: string;
  }): Promise<void> {
    try {
      if (mongoose.connection.readyState === 0 && process.env['MONGO_URL']) {
        await mongoose.connect(process.env['MONGO_URL']);
      }

      if (mongoose.connection.readyState !== 1) {
        return;
      }

      const AuditModel =
        (mongoose.models['AuditLog'] as mongoose.Model<unknown> | undefined) ||
        mongoose.model('AuditLog', AuditLogSchema);

      const auditDoc = new AuditModel({
        tenant_id: params.tenantId,
        user_id: params.userId,
        action: params.action,
        entity_type: 'tenant',
        entity_id: params.tenantId,
        before: params.before,
        after: params.after,
        ip: params.ip,
        created_at: new Date(),
      });
      await auditDoc.save();
    } catch (err) {
      this.logger.warn(
        `Failed to persist audit log in MongoDB: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
