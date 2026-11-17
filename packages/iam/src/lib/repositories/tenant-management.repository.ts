import { Injectable, Logger } from '@nestjs/common';
import type { Prisma, SellerServiceStatus, TenantStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '@orca/db';

import {
  invalidTenantStatusTransition,
  tenantNotFound,
} from '../domain/tenant-management.errors';
import {
  TenantStatusChangedEventV1,
  TENANT_STATUS_CHANGED_EVENT_VERSION,
} from '../domain/tenant-status-events';
import { AuditLogPort } from '../ports/audit-log.port';
import { TenantAccessCachePort } from '../ports/tenant-access-cache.port';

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
  readonly serviceStatus?: SellerServiceStatus;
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
  readonly serviceStatus?: SellerServiceStatus;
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
export class TenantManagementRepository {
  private readonly logger = new Logger(TenantManagementRepository.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantAccessCache: TenantAccessCachePort,
    private readonly auditLog: AuditLogPort,
  ) {}

  async findPaginatedTenants(
    params: FindPaginatedTenantsParams,
  ): Promise<PaginatedTenantsResult> {
    const {
      cursor,
      limit,
      search,
      status,
      serviceStatus,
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

    // When searching across tenants, platform administrators leverage the
    // platform_admin_user_read RLS policy by setting transaction-scoped app.is_platform_admin = 'true'.
    // Supports partial email matching with search terms >= 2 chars.
    let matchingTenantIdsFromEmail: string[] = [];
    if (search && search.trim().length >= 2) {
      try {
        const matchedUsers = await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT set_config('app.is_platform_admin', 'true', true)`;
          return tx.user.findMany({
            where: {
              email: { contains: search.trim(), mode: 'insensitive' },
              deletedAt: null,
            },
            select: { tenantId: true },
            take: 50,
          });
        });
        matchingTenantIdsFromEmail = matchedUsers.map((u) => u.tenantId);
      } catch (err) {
        this.logger.debug(
          `Email discovery via platform_admin_user_read skipped or failed: ${err}`,
        );
      }
    }

    const where: Prisma.TenantWhereInput = {
      deletedAt: null,
      ...(status ? { status } : {}),
      ...(serviceStatus ? { serviceStatus } : {}),
      ...(registeredFrom || registeredTo ? { createdAt: createdAtFilter } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { slug: { contains: search, mode: 'insensitive' } },
              ...(matchingTenantIdsFromEmail.length > 0
                ? [{ id: { in: matchingTenantIdsFromEmail } }]
                : []),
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

    // Read per-tenant data (user, subscription, usageCounter) inside withTenant(tenant.id)
    // to strictly adhere to PostgreSQL FORCE ROW LEVEL SECURITY.
    const tenantDetails = await Promise.all(
      pageTenants.map((t) =>
        this.prisma.withTenant(t.id, async (tx) => {
          const [adminUser, subscription, usageCounter] = await Promise.all([
            tx.user.findFirst({
              where: {
                tenantId: t.id,
                deletedAt: null,
                roles: {
                  some: {
                    role: { code: 'SELLER_OWNER' },
                  },
                },
              },
              select: { email: true },
              orderBy: { createdAt: 'asc' },
            }),
            tx.tenantSubscription.findFirst({
              where: {
                tenantId: t.id,
                status: 'ACTIVE',
              },
              include: { plan: true },
              orderBy: { createdAt: 'desc' },
            }),
            tx.tenantUsageCounter.findFirst({
              where: {
                tenantId: t.id,
                period,
              },
            }),
          ]);

          return {
            tenantId: t.id,
            adminUser,
            subscription,
            usageCounter,
          };
        }),
      ),
    );

    const adminUserMap = new Map<string, string>();
    const subscriptionMap = new Map<
      string,
      (typeof tenantDetails)[number]['subscription']
    >();
    const fallbackUsageMap = new Map<
      string,
      { orderCount: number; apiCallCount: number }
    >();

    for (const d of tenantDetails) {
      if (d.adminUser?.email) {
        adminUserMap.set(d.tenantId, d.adminUser.email);
      }
      if (d.subscription) {
        subscriptionMap.set(d.tenantId, d.subscription);
      }
      fallbackUsageMap.set(d.tenantId, {
        orderCount: d.usageCounter?.orderCount ?? 0,
        apiCallCount: d.usageCounter?.apiCallCount ?? 0,
      });
    }

    const realtimeQuotaMap =
      await this.tenantAccessCache.batchGetRealtimeQuotas(
        tenantIds,
        period,
        fallbackUsageMap,
      );

    const items: TenantSummaryData[] = pageTenants.map((tenant) => {
      const sub = subscriptionMap.get(tenant.id);
      const quota = realtimeQuotaMap.get(tenant.id) ?? {
        ordersUsed: 0,
        apiCallsUsed: 0,
      };

      return {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status,
        serviceStatus: tenant.serviceStatus,
        adminEmail: adminUserMap.get(tenant.id) ?? null,
        subscription: {
          planCode: sub?.plan?.code ?? null,
          planName: sub?.plan?.name ?? null,
          status: sub?.status ?? null,
          startDate: sub?.startDate ?? null,
          endDate: sub?.endDate ?? null,
        },
        quota: {
          ordersUsed: quota.ordersUsed,
          ordersTotal: sub?.plan?.orderQuota ?? 0,
          apiCallsUsed: quota.apiCallsUsed,
          apiCallsTotal: sub?.plan?.apiCallQuota ?? 0,
        },
        createdAt: tenant.createdAt,
        updatedAt: tenant.updatedAt,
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
        ...(isUuid ? { id: idOrSlug } : { slug: idOrSlug }),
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
                  code: 'SELLER_OWNER',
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

      // Report 3 (p. 122): suspension & restoration are stored directly on tenant columns.
      // Settings are preserved as fallback if columns are not yet populated.
      const suspension =
        tenant.status === 'SUSPENDED' &&
        (tenant.suspendedAt || suspendedAtSetting)
          ? {
              suspendedAt: (
                tenant.suspendedAt ??
                (suspendedAtSetting
                  ? new Date(suspendedAtSetting.value)
                  : new Date())
              ).toISOString(),
              suspendedBy:
                tenant.suspendedBy ??
                suspendedByEmailSetting?.value ??
                'System',
              reason:
                tenant.suspensionReason ?? suspensionReasonSetting?.value ?? '',
              internalNote:
                tenant.suspensionInternalNote ??
                suspensionInternalNoteSetting?.value ??
                null,
            }
          : null;

      const restoration =
        tenant.status === 'ACTIVE' &&
        (tenant.unsuspendedAt || unsuspendedAtSetting)
          ? {
              unsuspendedAt: (
                tenant.unsuspendedAt ??
                (unsuspendedAtSetting
                  ? new Date(unsuspendedAtSetting.value)
                  : new Date())
              ).toISOString(),
              unsuspendedBy:
                tenant.unsuspendedBy ??
                unsuspendedByEmailSetting?.value ??
                'System',
              reason:
                tenant.restorationReason ??
                restorationReasonSetting?.value ??
                '',
            }
          : null;

      const realtimeUsage = await this.tenantAccessCache.getRealtimeQuota(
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
        serviceStatus: tenant.serviceStatus,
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
    const nowIso = new Date().toISOString();

    const expectedOldStatus: TenantStatus =
      status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED';

    const transactionResult = await this.prisma.withOrcaContext(
      {
        actorScope: 'PLATFORM',
        platformUserId: actor.id,
        tenantId: id,
        action: 'seller_status.update',
      },
      async (tx) => {
        // 1. Acquire exclusive row lock to eliminate race conditions
        const lockedRows = await tx.$queryRaw<
          Array<{ id: string; status: string }>
        >`
        SELECT id, status FROM tenants
        WHERE id = ${id}::uuid AND deleted_at IS NULL
        FOR UPDATE
      `;

        if (!lockedRows || lockedRows.length === 0) {
          throw tenantNotFound(id);
        }

        const currentStatus = lockedRows[0]?.status;

        if (currentStatus === status) {
          throw invalidTenantStatusTransition(currentStatus, status);
        }

        // 2. Perform conditional atomic update on tenant record columns per Report 3 (p. 122)
        const now = new Date(nowIso);
        if (status === 'SUSPENDED') {
          const updateResult = await tx.tenant.updateMany({
            where: { id, status: expectedOldStatus, deletedAt: null },
            data: {
              status: 'SUSPENDED',
              suspendedAt: now,
              suspendedBy: actor.email,
              suspensionReason: reason,
              suspensionInternalNote: internalNote ?? null,
              unsuspendedAt: null,
              unsuspendedBy: null,
              restorationReason: null,
            },
          });

          if (updateResult.count === 0) {
            throw invalidTenantStatusTransition(
              currentStatus ?? 'UNKNOWN',
              status,
            );
          }

          // Revoke active refresh sessions
          await tx.refreshToken.updateMany({
            where: { tenantId: id, revokedAt: null },
            data: { revokedAt: now },
          });
        } else if (status === 'ACTIVE') {
          const updateResult = await tx.tenant.updateMany({
            where: { id, status: expectedOldStatus, deletedAt: null },
            data: {
              status: 'ACTIVE',
              unsuspendedAt: now,
              unsuspendedBy: actor.email,
              restorationReason: reason,
              suspendedAt: null,
              suspendedBy: null,
              suspensionReason: null,
              suspensionInternalNote: null,
            },
          });

          if (updateResult.count === 0) {
            throw invalidTenantStatusTransition(
              currentStatus ?? 'UNKNOWN',
              status,
            );
          }
        }

        // 3. Record transactional outbox event
        const outboxPayload: TenantStatusChangedEventV1 = {
          version: TENANT_STATUS_CHANGED_EVENT_VERSION,
          tenantId: id,
          beforeStatus: currentStatus ?? 'UNKNOWN',
          afterStatus: status,
          actorUserId: actor.id,
          actorEmail: actor.email,
          reason: status === 'SUSPENDED' ? reason : undefined,
          internalNote:
            status === 'SUSPENDED' ? (internalNote ?? null) : undefined,
          restorationReason: status === 'ACTIVE' ? reason : undefined,
          requestId: context?.requestId,
          ip: context?.ip,
          timestamp: nowIso,
        };

        // createMany = INSERT without RETURNING: a seller_status.update producer may write the outbox
        // but RLS denies reading the row back, so the id is generated here instead of returned.
        const outboxEventId = randomUUID();
        await tx.outboxEvent.createMany({
          data: [
            {
              id: outboxEventId,
              tenantId: id,
              aggregateType: 'tenant',
              aggregateId: id,
              type:
                status === 'SUSPENDED'
                  ? 'tenant.suspended'
                  : 'tenant.unsuspended',
              payload: outboxPayload as unknown as Prisma.InputJsonValue,
              status: 'PENDING',
            },
          ],
        });

        return {
          oldStatus: currentStatus ?? expectedOldStatus,
          outboxEventId,
        };
      },
    );

    // 4. Invalidate / block cache & API ingest with Redis retry (3 attempts)
    // Report 3 (p. 123): When Redis fails after 3 retries, log critical but DB suspension remains effective.
    try {
      if (status === 'SUSPENDED') {
        await this.tenantAccessCache.blockTenantIngest(id);
      } else {
        await this.tenantAccessCache.unblockTenantIngest(id);
      }
    } catch (redisErr) {
      this.logger.error({
        event: 'tenant_cache_sync_critical_failure',
        tenantId: id,
        targetStatus: status,
        message:
          'Redis cache synchronization exhausted 3 retries. DB suspension remains committed; proceeding with audit log.',
        error: redisErr instanceof Error ? redisErr.message : String(redisErr),
      });
    }

    // 5. Record immutable audit log in MongoDB with retry & durable outbox fallback
    try {
      await this.auditLog.record({
        tenantId: id,
        userId: actor.id,
        entityType: 'tenant',
        entityId: id,
        action:
          status === 'SUSPENDED' ? 'TENANT_SUSPENDED' : 'TENANT_UNSUSPENDED',
        before: { status: transactionResult.oldStatus },
        after: {
          status,
          ...(status === 'SUSPENDED'
            ? { reason, internalNote: internalNote ?? null }
            : { restorationReason: reason }),
        },
        ip: context?.ip,
        outboxEventId: transactionResult.outboxEventId,
      });

      // Synchronous audit logging succeeded: mark ONLY this specific outbox event as PUBLISHED
      await this.prisma.outboxEvent.updateMany({
        where: {
          id: transactionResult.outboxEventId,
          status: 'PENDING',
        },
        data: {
          status: 'PUBLISHED',
          publishedAt: new Date(),
        },
      });
    } catch (auditErr) {
      this.logger.error({
        event: 'audit_log_sync_failed_deferred_to_outbox',
        tenantId: id,
        error: auditErr instanceof Error ? auditErr.message : String(auditErr),
        message:
          'Audit log write to MongoDB failed after retries. The outbox_events record remains PENDING for the outbox consumer.',
      });
    }

    // 7. Load and return refreshed tenant detail
    const refreshedDetail = await this.findTenantDetailByIdOrSlug(id);
    if (!refreshedDetail) {
      throw tenantNotFound(id);
    }
    return refreshedDetail;
  }
}
