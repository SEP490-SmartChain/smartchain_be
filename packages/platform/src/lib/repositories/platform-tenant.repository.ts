import { Injectable } from '@nestjs/common';
import type { Prisma, TenantStatus, UserStatus } from '@prisma/client';
import { PrismaService } from '@smartchain/db';

import {
  invalidTenantStatusTransition,
  tenantNotFound,
} from '../domain/platform.errors';
import type { TenantStatusMutationContext } from '../services/tenant-management.service';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SAFE_TENANT_SETTING_KEYS = [
  'COMPANY_PHONE',
  'COMPANY_TAX_ID',
] as const;

export type SafeTenantSettingKey = (typeof SAFE_TENANT_SETTING_KEYS)[number];

export interface TenantSummaryData {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly status: TenantStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly phone: string | null;
  readonly taxId: string | null;
  readonly subscription: {
    readonly planCode: string | null;
    readonly planName: string | null;
    readonly status: string | null;
    readonly startDate: Date | null;
    readonly endDate: Date | null;
  };
  readonly stats: {
    readonly userCount: number;
    readonly warehouseCount: number;
    readonly orderCount: number;
  };
}

export interface TenantDetailData extends TenantSummaryData {
  readonly settings: {
    readonly key: string;
    readonly value: string;
  }[];
  readonly users: {
    readonly id: string;
    readonly email: string;
    readonly fullName: string;
    readonly status: UserStatus;
    readonly lastLoginAt: Date | null;
    readonly createdAt: Date;
  }[];
  readonly subscriptions: {
    readonly id: string;
    readonly planCode: string;
    readonly planName: string;
    readonly status: string;
    readonly startDate: Date;
    readonly endDate: Date | null;
    readonly orderQuota: number;
    readonly apiCallQuota: number;
  }[];
  readonly usageCounters: {
    readonly period: string;
    readonly orderCount: number;
    readonly apiCallCount: number;
  }[];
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
  readonly sortBy?: 'createdAt' | 'name' | 'status';
  readonly sortOrder?: 'asc' | 'desc';
}

@Injectable()
export class PlatformTenantRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findPaginatedTenants(
    params: FindPaginatedTenantsParams,
  ): Promise<PaginatedTenantsResult> {
    const {
      cursor,
      limit,
      search,
      status,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = params;

    const isSearchUuid = search ? UUID_REGEX.test(search) : false;

    const where: Prisma.TenantWhereInput = {
      deletedAt: null,
      ...(status ? { status } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { slug: { contains: search, mode: 'insensitive' } },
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

    const items = await Promise.all(
      pageTenants.map((t) => this.loadTenantSummaryInTenantContext(t)),
    );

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

    return this.prisma.withTenant(tenant.id, async (tx) => {
      const [
        settings,
        subscriptions,
        usageCounters,
        users,
        userCount,
        warehouseCount,
        orderCount,
      ] = await Promise.all([
        tx.tenantSetting.findMany({
          where: {
            deletedAt: null,
            key: { in: [...SAFE_TENANT_SETTING_KEYS] },
          },
        }),
        tx.tenantSubscription.findMany({
          include: { plan: true },
          orderBy: { createdAt: 'desc' },
        }),
        tx.tenantUsageCounter.findMany({
          orderBy: { period: 'desc' },
          take: 12,
        }),
        tx.user.findMany({
          where: { deletedAt: null },
          select: {
            id: true,
            email: true,
            fullName: true,
            status: true,
            lastLoginAt: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        tx.user.count({ where: { deletedAt: null } }),
        tx.warehouse.count({ where: { deletedAt: null } }),
        tx.order.count(),
      ]);

      const phoneSetting = settings.find((s) => s.key === 'COMPANY_PHONE');
      const taxIdSetting = settings.find((s) => s.key === 'COMPANY_TAX_ID');
      const activeSub = subscriptions.find((sub) => sub.status === 'ACTIVE');

      return {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status,
        phone: phoneSetting?.value ?? null,
        taxId: taxIdSetting?.value ?? null,
        subscription: {
          planCode: activeSub?.plan?.code ?? null,
          planName: activeSub?.plan?.name ?? null,
          status: activeSub?.status ?? null,
          startDate: activeSub?.startDate ?? null,
          endDate: activeSub?.endDate ?? null,
        },
        stats: {
          userCount,
          warehouseCount,
          orderCount,
        },
        settings: settings.map((s) => ({
          key: s.key,
          value: s.value,
        })),
        users: users.map((u) => ({
          id: u.id,
          email: u.email,
          fullName: u.fullName,
          status: u.status,
          lastLoginAt: u.lastLoginAt,
          createdAt: u.createdAt,
        })),
        subscriptions: subscriptions.map((sub) => ({
          id: sub.id,
          planCode: sub.plan.code,
          planName: sub.plan.name,
          status: sub.status,
          startDate: sub.startDate,
          endDate: sub.endDate,
          orderQuota: sub.plan.orderQuota,
          apiCallQuota: sub.plan.apiCallQuota,
        })),
        usageCounters: usageCounters.map((u) => ({
          period: u.period,
          orderCount: u.orderCount,
          apiCallCount: u.apiCallCount,
        })),
        createdAt: tenant.createdAt,
        updatedAt: tenant.updatedAt,
      };
    });
  }

  async updateTenantStatus(
    id: string,
    status: TenantStatus,
    context?: TenantStatusMutationContext,
  ): Promise<TenantSummaryData> {
    return this.prisma.withTenant(id, async (tx) => {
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

      if (context) {
        await tx.outboxEvent.create({
          data: {
            tenantId: id,
            aggregateType: 'TENANT',
            aggregateId: id,
            type: 'tenant.status_changed',
            payload: {
              tenantId: id,
              oldStatus: existing.status,
              newStatus: status,
              actorId: context.actorId,
              actorEmail: context.actorEmail,
              requestId: context.requestId,
              ip: context.ip,
              timestamp: new Date().toISOString(),
            },
            status: 'PENDING',
          },
        });
      }

      const [settings, activeSub, userCount, warehouseCount, orderCount] =
        await Promise.all([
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
          tx.user.count({ where: { deletedAt: null } }),
          tx.warehouse.count({ where: { deletedAt: null } }),
          tx.order.count(),
        ]);

      const phoneSetting = settings.find((s) => s.key === 'COMPANY_PHONE');
      const taxIdSetting = settings.find((s) => s.key === 'COMPANY_TAX_ID');

      return {
        id: updated.id,
        name: updated.name,
        slug: updated.slug,
        status: updated.status,
        phone: phoneSetting?.value ?? null,
        taxId: taxIdSetting?.value ?? null,
        subscription: {
          planCode: activeSub?.plan?.code ?? null,
          planName: activeSub?.plan?.name ?? null,
          status: activeSub?.status ?? null,
          startDate: activeSub?.startDate ?? null,
          endDate: activeSub?.endDate ?? null,
        },
        stats: {
          userCount,
          warehouseCount,
          orderCount,
        },
        createdAt: updated.createdAt,
        updatedAt: updated.updatedAt,
      };
    });
  }

  private async loadTenantSummaryInTenantContext(tenant: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly status: TenantStatus;
    readonly createdAt: Date;
    readonly updatedAt: Date;
  }): Promise<TenantSummaryData> {
    return this.prisma.withTenant(tenant.id, async (tx) => {
      const [settings, activeSub, userCount, warehouseCount, orderCount] =
        await Promise.all([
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
          tx.user.count({ where: { deletedAt: null } }),
          tx.warehouse.count({ where: { deletedAt: null } }),
          tx.order.count(),
        ]);

      const phoneSetting = settings.find((s) => s.key === 'COMPANY_PHONE');
      const taxIdSetting = settings.find((s) => s.key === 'COMPANY_TAX_ID');

      return {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status,
        phone: phoneSetting?.value ?? null,
        taxId: taxIdSetting?.value ?? null,
        subscription: {
          planCode: activeSub?.plan?.code ?? null,
          planName: activeSub?.plan?.name ?? null,
          status: activeSub?.status ?? null,
          startDate: activeSub?.startDate ?? null,
          endDate: activeSub?.endDate ?? null,
        },
        stats: {
          userCount,
          warehouseCount,
          orderCount,
        },
        createdAt: tenant.createdAt,
        updatedAt: tenant.updatedAt,
      };
    });
  }
}
