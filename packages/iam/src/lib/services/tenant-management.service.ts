import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { TenantStatus, type Prisma } from '@prisma/client';
import {
  ApplicationError,
  RealtimeEventBusPort,
  type CursorPaginatedData,
} from '@orca/shared';

import {
  invalidDateRange,
  tenantNotFound,
} from '../domain/tenant-management.errors';
import type { TenantListQueryDto } from '../dto/tenant-query.dto';
import type {
  TenantDetailResponseDto,
  TenantSummaryResponseDto,
} from '../dto/tenant-response.dto';
import {
  SuspensionReasonEnum,
  type UpdateTenantStatusDto,
} from '../dto/update-tenant-status.dto';
import { TenantNotificationPort } from '../ports/tenant-notification.port';
import {
  TenantManagementRepository,
  type TenantDetailData,
  type TenantSummaryData,
} from '../repositories/tenant-management.repository';

export interface TenantStatusMutationContext {
  readonly actorId: string;
  readonly actorEmail: string;
  readonly requestId?: string;
  readonly ip?: string;
}

const VALID_SUSPENSION_REASONS = new Set<string>(
  Object.values(SuspensionReasonEnum),
);

@Injectable()
export class TenantManagementService {
  private readonly logger = new Logger(TenantManagementService.name);

  constructor(
    private readonly repository: TenantManagementRepository,
    @Optional() private readonly notificationPort?: TenantNotificationPort,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  static async readRegisteredContacts(
    tx: Pick<Prisma.TransactionClient, 'tenantSetting'>,
    tenantId: string,
  ): Promise<{ phone: string | null; taxId: string | null }> {
    const settings = await tx.tenantSetting.findMany({
      where: {
        tenantId,
        deletedAt: null,
        key: { in: ['COMPANY_PHONE', 'COMPANY_TAX_ID'] },
      },
      select: { key: true, value: true },
    });
    const phone = settings.find(
      (setting) => setting.key === 'COMPANY_PHONE',
    )?.value;
    const taxId = settings.find(
      (setting) => setting.key === 'COMPANY_TAX_ID',
    )?.value;
    return {
      phone: typeof phone === 'string' && phone.trim() ? phone : null,
      taxId: typeof taxId === 'string' && taxId.trim() ? taxId : null,
    };
  }

  async listTenants(
    query: TenantListQueryDto,
  ): Promise<CursorPaginatedData<TenantSummaryResponseDto>> {
    const {
      cursor,
      limit = 20,
      search,
      status,
      serviceStatus,
      registeredFrom,
      registeredTo,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = query;

    if (registeredFrom && registeredTo) {
      const fromDate = new Date(registeredFrom);
      const toDate = new Date(registeredTo);
      if (toDate < fromDate) {
        throw invalidDateRange(registeredFrom, registeredTo);
      }
    }

    const result = await this.repository.findPaginatedTenants({
      cursor,
      limit,
      search,
      status,
      serviceStatus,
      registeredFrom,
      registeredTo,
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
    dto: UpdateTenantStatusDto,
    context: TenantStatusMutationContext,
  ): Promise<TenantDetailResponseDto> {
    const trimmedReason = dto.reason.trim();

    if (dto.status === TenantStatus.ACTIVE && trimmedReason.length < 10) {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'VALIDATION.INVALID_REASON',
        message:
          'Restoration reason must be between 10 and 500 characters long.',
        messageKey: 'validation.restorationReasonLength',
        details: { min: 10, max: 500, actualLength: trimmedReason.length },
      });
    }

    if (
      dto.status === TenantStatus.SUSPENDED &&
      !VALID_SUSPENSION_REASONS.has(trimmedReason)
    ) {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'VALIDATION.INVALID_REASON',
        message:
          'Suspension reason must be one of: PAYMENT_DEFAULT, CONTRACT_VIOLATION, ADMIN_REQUEST.',
        messageKey: 'validation.suspensionReasonInvalid',
        details: {
          allowedOptions: Object.values(SuspensionReasonEnum),
          actual: trimmedReason,
        },
      });
    }

    const detail = await this.repository.updateTenantStatus({
      id,
      status: dto.status,
      reason: trimmedReason,
      internalNote: dto.internalNote?.trim(),
      actor: {
        id: context.actorId,
        email: context.actorEmail,
      },
      context: {
        requestId: context.requestId,
        ip: context.ip,
      },
    });

    if (this.notificationPort && detail.adminEmail) {
      await this.notificationPort.notifyStatusChanged({
        toEmail: detail.adminEmail,
        tenantName: detail.name,
        tenantId: detail.id,
        status: detail.status,
        reason: trimmedReason,
        internalNote: dto.internalNote?.trim(),
      });
    }

    void this.realtime
      ?.emitDomainSignal({
        dedupKey: `tenant-status:${detail.id}:${detail.status}:${context.requestId ?? detail.updatedAt.toISOString()}`,
        topic: 'tenant.status_changed',
        tenantId: detail.id,
        payload: {
          tenantId: detail.id,
          tenantName: detail.name,
          status: detail.status,
          reason: trimmedReason,
        },
      })
      .catch(() => undefined);

    return this.mapToDetailDto(detail);
  }

  private mapToSummaryDto(data: TenantSummaryData): TenantSummaryResponseDto {
    return {
      id: data.id,
      name: data.name,
      slug: data.slug,
      status: data.status,
      ...(data.serviceStatus ? { serviceStatus: data.serviceStatus } : {}),
      adminEmail: data.adminEmail,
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
      quota: {
        ordersUsed: data.quota.ordersUsed,
        ordersTotal: data.quota.ordersTotal,
        apiCallsUsed: data.quota.apiCallsUsed,
        apiCallsTotal: data.quota.apiCallsTotal,
      },
      createdAt: data.createdAt.toISOString(),
      updatedAt: data.updatedAt.toISOString(),
    };
  }

  private mapToDetailDto(data: TenantDetailData): TenantDetailResponseDto {
    const summary = this.mapToSummaryDto(data);

    return {
      ...summary,
      phone: data.phone,
      taxId: data.taxId,
      suspension: data.suspension,
      restoration: data.restoration,
      aggregates: data.aggregates,
    };
  }
}
