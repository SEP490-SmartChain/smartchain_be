import { Injectable } from '@nestjs/common';
import type { Prisma, TenantStatus } from '@prisma/client';
import { PrismaService } from '@smartchain/db';
import type { CursorPaginatedData } from '@smartchain/shared';

import { tenantNotFound } from '../domain/platform.errors';
import type { TenantListQueryDto } from '../dto/tenant-query.dto';
import type {
  TenantDetailResponseDto,
  TenantSummaryResponseDto,
} from '../dto/tenant-response.dto';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type TenantWithRelations = Prisma.TenantGetPayload<{
  include: {
    settings: true;
    subscriptions: {
      include: { plan: true };
    };
    _count: {
      select: { users: true; warehouses: true; orders: true };
    };
  };
}>;

type TenantDetailWithRelations = Prisma.TenantGetPayload<{
  include: {
    settings: true;
    subscriptions: {
      include: { plan: true };
    };
    usageCounters: true;
    users: {
      select: {
        id: true;
        email: true;
        fullName: true;
        status: true;
        lastLoginAt: true;
        createdAt: true;
      };
    };
    _count: {
      select: { users: true; warehouses: true; orders: true };
    };
  };
}>;

@Injectable()
export class TenantManagementService {
  constructor(private readonly prisma: PrismaService) {}

  async listTenants(
    query: TenantListQueryDto,
  ): Promise<CursorPaginatedData<TenantSummaryResponseDto>> {
    const {
      cursor,
      limit = 20,
      search,
      status,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = query;

    const where: Prisma.TenantWhereInput = {
      deletedAt: null,
      ...(status ? { status } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { slug: { contains: search, mode: 'insensitive' } },
              {
                settings: {
                  some: {
                    key: { in: ['COMPANY_PHONE', 'COMPANY_TAX_ID'] },
                    value: { contains: search, mode: 'insensitive' },
                    deletedAt: null,
                  },
                },
              },
            ],
          }
        : {}),
    };

    const tenants = await this.prisma.tenant.findMany({
      where,
      take: limit + 1,
      skip: cursor ? 1 : 0,
      cursor: cursor ? { id: cursor } : undefined,
      orderBy: { [sortBy]: sortOrder },
      include: {
        settings: {
          where: { deletedAt: null },
        },
        subscriptions: {
          where: { status: 'ACTIVE' },
          include: { plan: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        _count: {
          select: { users: true, warehouses: true, orders: true },
        },
      },
    });

    const hasNext = tenants.length > limit;
    const items = hasNext ? tenants.slice(0, -1) : tenants;
    const lastItem = items[items.length - 1];
    const nextCursor = hasNext && lastItem ? lastItem.id : null;

    return {
      items: items.map((tenant) => this.mapToSummaryDto(tenant)),
      pagination: {
        limit,
        hasNext,
        nextCursor,
      },
    };
  }

  async getTenantByIdOrSlug(
    idOrSlug: string,
  ): Promise<TenantDetailResponseDto> {
    const isUuid = UUID_REGEX.test(idOrSlug);

    const tenant = await this.prisma.tenant.findFirst({
      where: {
        deletedAt: null,
        ...(isUuid
          ? { OR: [{ id: idOrSlug }, { slug: idOrSlug }] }
          : { slug: idOrSlug }),
      },
      include: {
        settings: {
          where: { deletedAt: null },
        },
        subscriptions: {
          include: { plan: true },
          orderBy: { createdAt: 'desc' },
        },
        usageCounters: {
          orderBy: { createdAt: 'desc' },
          take: 12,
        },
        users: {
          where: { deletedAt: null },
          select: {
            id: true,
            email: true,
            fullName: true,
            status: true,
            lastLoginAt: true,
            createdAt: true,
          },
          take: 50,
        },
        _count: {
          select: { users: true, warehouses: true, orders: true },
        },
      },
    });

    if (!tenant) {
      throw tenantNotFound(idOrSlug);
    }

    return this.mapToDetailDto(tenant);
  }

  async updateTenantStatus(
    id: string,
    status: TenantStatus,
  ): Promise<TenantSummaryResponseDto> {
    const existing = await this.prisma.tenant.findFirst({
      where: { id, deletedAt: null },
    });

    if (!existing) {
      throw tenantNotFound(id);
    }

    const updated = await this.prisma.tenant.update({
      where: { id },
      data: { status },
      include: {
        settings: {
          where: { deletedAt: null },
        },
        subscriptions: {
          where: { status: 'ACTIVE' },
          include: { plan: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        _count: {
          select: { users: true, warehouses: true, orders: true },
        },
      },
    });

    return this.mapToSummaryDto(updated);
  }

  private mapToSummaryDto(
    tenant: TenantWithRelations,
  ): TenantSummaryResponseDto {
    const phoneSetting = tenant.settings.find((s) => s.key === 'COMPANY_PHONE');
    const taxIdSetting = tenant.settings.find(
      (s) => s.key === 'COMPANY_TAX_ID',
    );
    const activeSub = tenant.subscriptions[0];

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
        startDate: activeSub?.startDate
          ? activeSub.startDate.toISOString()
          : null,
        endDate: activeSub?.endDate ? activeSub.endDate.toISOString() : null,
      },
      stats: {
        userCount: tenant._count.users,
        warehouseCount: tenant._count.warehouses,
        orderCount: tenant._count.orders,
      },
      createdAt: tenant.createdAt.toISOString(),
      updatedAt: tenant.updatedAt.toISOString(),
    };
  }

  private mapToDetailDto(
    tenant: TenantDetailWithRelations,
  ): TenantDetailResponseDto {
    const summary = this.mapToSummaryDto(tenant);

    return {
      ...summary,
      settings: tenant.settings.map((s) => ({
        key: s.key,
        value: s.value,
      })),
      users: tenant.users.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.fullName,
        status: u.status,
        lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
        createdAt: u.createdAt.toISOString(),
      })),
      subscriptions: tenant.subscriptions.map((sub) => ({
        id: sub.id,
        planCode: sub.plan.code,
        planName: sub.plan.name,
        status: sub.status,
        startDate: sub.startDate.toISOString(),
        endDate: sub.endDate ? sub.endDate.toISOString() : null,
        orderQuota: sub.plan.orderQuota,
        apiCallQuota: sub.plan.apiCallQuota,
      })),
      usageCounters: tenant.usageCounters.map((u) => ({
        period: u.period,
        orderCount: u.orderCount,
        apiCallCount: u.apiCallCount,
      })),
    };
  }
}
