import { Injectable } from '@nestjs/common';
import type { TenantStatus } from '@prisma/client';
import type { CursorPaginatedData } from '@smartchain/shared';

import { tenantNotFound } from '../domain/platform.errors';
import type { TenantListQueryDto } from '../dto/tenant-query.dto';
import type {
  TenantDetailResponseDto,
  TenantSummaryResponseDto,
} from '../dto/tenant-response.dto';
import {
  PlatformTenantRepository,
  type TenantDetailData,
  type TenantSummaryData,
} from '../repositories/platform-tenant.repository';

export interface TenantStatusMutationContext {
  readonly actorId: string;
  readonly actorEmail: string;
  readonly requestId: string;
  readonly ip: string;
}

@Injectable()
export class TenantManagementService {
  constructor(private readonly repository: PlatformTenantRepository) {}

  async listTenants(
    query: TenantListQueryDto,
  ): Promise<CursorPaginatedData<TenantSummaryResponseDto>> {
    const { cursor, limit = 20, search, status, sortBy, sortOrder } = query;

    const result = await this.repository.findPaginatedTenants({
      cursor,
      limit,
      search,
      status,
      sortBy,
      sortOrder,
    });

    return {
      items: result.items.map((item) => this.mapToSummaryDto(item)),
      pagination: {
        limit,
        hasNext: result.hasNext,
        nextCursor: result.nextCursor,
      },
    };
  }

  async getTenantByIdOrSlug(
    idOrSlug: string,
  ): Promise<TenantDetailResponseDto> {
    const tenant = await this.repository.findTenantDetailByIdOrSlug(idOrSlug);

    if (!tenant) {
      throw tenantNotFound(idOrSlug);
    }

    return this.mapToDetailDto(tenant);
  }

  async updateTenantStatus(
    id: string,
    status: TenantStatus,
    context?: TenantStatusMutationContext,
  ): Promise<TenantSummaryResponseDto> {
    const updated = await this.repository.updateTenantStatus(
      id,
      status,
      context,
    );

    return this.mapToSummaryDto(updated);
  }

  private mapToSummaryDto(data: TenantSummaryData): TenantSummaryResponseDto {
    return {
      id: data.id,
      name: data.name,
      slug: data.slug,
      status: data.status,
      phone: data.phone,
      taxId: data.taxId,
      subscription: {
        planCode: data.subscription.planCode,
        planName: data.subscription.planName,
        status: data.subscription.status,
        startDate: data.subscription.startDate
          ? data.subscription.startDate.toISOString()
          : null,
        endDate: data.subscription.endDate
          ? data.subscription.endDate.toISOString()
          : null,
      },
      stats: {
        userCount: data.stats.userCount,
        warehouseCount: data.stats.warehouseCount,
        orderCount: data.stats.orderCount,
      },
      createdAt: data.createdAt.toISOString(),
      updatedAt: data.updatedAt.toISOString(),
    };
  }

  private mapToDetailDto(data: TenantDetailData): TenantDetailResponseDto {
    const summary = this.mapToSummaryDto(data);

    return {
      ...summary,
      settings: data.settings.map((s) => ({
        key: s.key,
        value: s.value,
      })),
      users: data.users.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.fullName,
        status: u.status,
        lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
        createdAt: u.createdAt.toISOString(),
      })),
      subscriptions: data.subscriptions.map((sub) => ({
        id: sub.id,
        planCode: sub.planCode,
        planName: sub.planName,
        status: sub.status,
        startDate: sub.startDate.toISOString(),
        endDate: sub.endDate ? sub.endDate.toISOString() : null,
        orderQuota: sub.orderQuota,
        apiCallQuota: sub.apiCallQuota,
      })),
      usageCounters: data.usageCounters.map((u) => ({
        period: u.period,
        orderCount: u.orderCount,
        apiCallCount: u.apiCallCount,
      })),
    };
  }
}
