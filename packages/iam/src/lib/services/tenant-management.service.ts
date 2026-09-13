import { Injectable, Logger, Optional } from '@nestjs/common';
import { TenantStatus } from '@prisma/client';
import { ApplicationError, type CursorPaginatedData } from '@smartchain/shared';

import { SmtpEmailTransport } from '../adapters/smtp-email-transport';
import {
  invalidDateRange,
  tenantNotFound,
} from '../domain/tenant-management.errors';
import type { TenantListQueryDto } from '../dto/tenant-query.dto';
import type {
  TenantDetailResponseDto,
  TenantSummaryResponseDto,
} from '../dto/tenant-response.dto';
import type { UpdateTenantStatusDto } from '../dto/update-tenant-status.dto';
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

@Injectable()
export class TenantManagementService {
  private readonly logger = new Logger(TenantManagementService.name);

  constructor(
    private readonly repository: TenantManagementRepository,
    @Optional() private readonly emailTransport?: SmtpEmailTransport,
  ) {}

  async listTenants(
    query: TenantListQueryDto,
  ): Promise<CursorPaginatedData<TenantSummaryResponseDto>> {
    const {
      cursor,
      limit = 20,
      search,
      status,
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
        message: 'Restoration reason must be at least 10 characters long.',
        messageKey: 'validation.minLength',
        details: { min: 10, actualLength: trimmedReason.length },
      });
    }

    if (dto.status === TenantStatus.SUSPENDED && trimmedReason.length < 5) {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'VALIDATION.INVALID_REASON',
        message: 'Suspension reason must be at least 5 characters long.',
        messageKey: 'validation.minLength',
        details: { min: 5, actualLength: trimmedReason.length },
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

    if (this.emailTransport && detail.adminEmail) {
      const isSuspended = detail.status === TenantStatus.SUSPENDED;
      const subject = isSuspended
        ? `[SmartChain] Notice: Your Workspace "${detail.name}" Has Been Suspended`
        : `[SmartChain] Notice: Your Workspace "${detail.name}" Has Been Re-activated`;

      const html = isSuspended
        ? `<div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2 style="color: #dc2626;">SmartChain Workspace Suspension Notice</h2>
            <p>Dear Workspace Administrator,</p>
            <p>Your workspace <strong>${detail.name}</strong> (${detail.slug}) has been suspended by the platform administration team.</p>
            <div style="background-color: #fef2f2; border-left: 4px solid #dc2626; padding: 12px 16px; margin: 20px 0;">
              <p style="margin: 0; font-weight: bold; color: #991b1b;">Reason for suspension:</p>
              <p style="margin: 8px 0 0 0; color: #7f1d1d;">${trimmedReason}</p>
            </div>
            <p>While suspended, API keys and workspace access for all users are temporarily locked.</p>
            <p>If you believe this is an error or wish to resolve this, please contact SmartChain support.</p>
          </div>`
        : `<div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2 style="color: #16a34a;">SmartChain Workspace Re-activation Notice</h2>
            <p>Dear Workspace Administrator,</p>
            <p>Your workspace <strong>${detail.name}</strong> (${detail.slug}) has been re-activated and restored to active status.</p>
            <div style="background-color: #f0fdf4; border-left: 4px solid #16a34a; padding: 12px 16px; margin: 20px 0;">
              <p style="margin: 0; font-weight: bold; color: #166534;">Restoration notes:</p>
              <p style="margin: 8px 0 0 0; color: #14532d;">${trimmedReason}</p>
            </div>
            <p>Your workspace users and integrations can now resume normal operations.</p>
          </div>`;

      try {
        await this.emailTransport.sendMail({
          to: detail.adminEmail,
          subject,
          html,
        });
        this.logger.log(
          `Notification email sent to ${detail.adminEmail} for workspace ${detail.id} status transition to ${detail.status}`,
        );
      } catch (err) {
        this.logger.warn(
          `Failed to send status change notification email to ${detail.adminEmail}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return this.mapToDetailDto(detail);
  }

  private mapToSummaryDto(data: TenantSummaryData): TenantSummaryResponseDto {
    return {
      id: data.id,
      name: data.name,
      slug: data.slug,
      status: data.status,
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
