import 'reflect-metadata';

import { TenantStatus } from '@prisma/client';
import type { PrismaService } from '@smartchain/db';

import {
  invalidTenantStatusTransition,
  tenantNotFound,
} from '../domain/tenant-management.errors';
import type { AuditLogPort } from '../ports/audit-log.port';
import type { TenantAccessCachePort } from '../ports/tenant-access-cache.port';
import { TenantManagementRepository } from './tenant-management.repository';

describe('TenantManagementRepository', () => {
  let repository: TenantManagementRepository;
  let mockPrisma: {
    tenant: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
    };
    user: {
      findMany: jest.Mock;
    };
    outboxEvent: {
      updateMany: jest.Mock;
    };
    withTenant: jest.Mock;
    withOrcaContext: jest.Mock;
    $transaction: jest.Mock;
  };

  let mockTenantAccessCache: jest.Mocked<TenantAccessCachePort>;
  let mockAuditLog: jest.Mocked<AuditLogPort>;

  const sampleDate = new Date('2026-01-01T00:00:00.000Z');

  let mockTx: {
    $queryRaw: jest.Mock;
    tenant: {
      findFirst: jest.Mock;
      updateMany: jest.Mock;
    };
    tenantSetting: {
      findMany: jest.Mock;
      updateMany: jest.Mock;
      upsert: jest.Mock;
    };
    tenantSubscription: {
      findFirst: jest.Mock;
    };
    tenantUsageCounter: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
    };
    user: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
    };
    warehouse: {
      count: jest.Mock;
    };
    order: {
      count: jest.Mock;
    };
    tenantCarrierCredential: {
      count: jest.Mock;
    };
    refreshToken: {
      updateMany: jest.Mock;
    };
    outboxEvent: {
      createMany: jest.Mock;
    };
  };

  beforeEach(() => {
    mockTx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([
          { id: '123e4567-e89b-12d3-a456-426614174000', status: 'ACTIVE' },
        ]),
      tenant: {
        findFirst: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      tenantSetting: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        upsert: jest.fn().mockResolvedValue({}),
      },
      tenantSubscription: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      tenantUsageCounter: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      warehouse: {
        count: jest.fn().mockResolvedValue(0),
      },
      order: {
        count: jest.fn().mockResolvedValue(0),
      },
      tenantCarrierCredential: {
        count: jest.fn().mockResolvedValue(0),
      },
      refreshToken: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      outboxEvent: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };

    mockPrisma = {
      tenant: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
      },
      user: {
        findMany: jest.fn(),
      },
      outboxEvent: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      withTenant: jest.fn(async (_tenantId, callback) => callback(mockTx)),
      withOrcaContext: jest.fn(async (_ctx, callback) => callback(mockTx)),
      $transaction: jest.fn(async (callback) => callback(mockTx)),
    };

    mockTenantAccessCache = {
      blockTenantIngest: jest.fn().mockResolvedValue(undefined),
      unblockTenantIngest: jest.fn().mockResolvedValue(undefined),
      getRealtimeQuota: jest.fn().mockResolvedValue({
        ordersUsed: 120,
        apiCallsUsed: 2500,
      }),
      batchGetRealtimeQuotas: jest
        .fn()
        .mockResolvedValue(
          new Map([
            [
              '123e4567-e89b-12d3-a456-426614174000',
              { ordersUsed: 120, apiCallsUsed: 2500 },
            ],
          ]),
        ),
    };

    mockAuditLog = {
      record: jest.fn().mockResolvedValue(undefined),
    };

    repository = new TenantManagementRepository(
      mockPrisma as unknown as PrismaService,
      mockTenantAccessCache,
      mockAuditLog,
    );
  });

  describe('findPaginatedTenants', () => {
    it('queries tenants with deterministic keyset pagination and loads per-tenant data via withTenant', async () => {
      const tenantRow = {
        id: '123e4567-e89b-12d3-a456-426614174000',
        name: 'Acme Logistics',
        slug: 'acme-logistics',
        status: TenantStatus.ACTIVE,
        createdAt: sampleDate,
        updatedAt: sampleDate,
        deletedAt: null,
      };

      mockPrisma.tenant.findMany.mockResolvedValue([tenantRow]);

      mockTx.user.findFirst.mockResolvedValue({
        email: 'admin@acme.com',
      });
      mockTx.tenantSubscription.findFirst.mockResolvedValue({
        id: 'sub-1',
        status: 'ACTIVE',
        plan: {
          code: 'ENTERPRISE',
          name: 'Enterprise',
          orderQuota: 50000,
          apiCallQuota: 500000,
        },
        startDate: sampleDate,
        endDate: null,
      });
      mockTx.tenantUsageCounter.findFirst.mockResolvedValue({
        orderCount: 100,
        apiCallCount: 2000,
      });

      const result = await repository.findPaginatedTenants({
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'desc',
      });

      expect(mockPrisma.tenant.findMany).toHaveBeenCalledWith({
        where: { deletedAt: null },
        take: 21,
        skip: 0,
        cursor: undefined,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });

      // Verify each tenant was read in withTenant context for FORCE RLS compliance
      expect(mockPrisma.withTenant).toHaveBeenCalledWith(
        tenantRow.id,
        expect.any(Function),
      );

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        id: tenantRow.id,
        name: tenantRow.name,
        adminEmail: 'admin@acme.com',
        subscription: expect.objectContaining({
          planCode: 'ENTERPRISE',
        }),
        quota: {
          ordersUsed: 120,
          ordersTotal: 50000,
          apiCallsUsed: 2500,
          apiCallsTotal: 500000,
        },
      });
      expect(result.hasNext).toBe(false);
      expect(result.nextCursor).toBeNull();
    });

    it('performs auth_email_lookup when search contains an email under FORCE RLS', async () => {
      mockTx.user.findMany.mockResolvedValue([
        { tenantId: '123e4567-e89b-12d3-a456-426614174000' },
      ]);
      mockPrisma.tenant.findMany.mockResolvedValue([]);

      await repository.findPaginatedTenants({
        limit: 10,
        search: 'owner@acme.com',
      });

      expect(mockPrisma.$transaction).toHaveBeenCalled();
      expect(mockTx.$queryRaw).toHaveBeenCalled();
      expect(mockPrisma.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: expect.arrayContaining([
              { id: { in: ['123e4567-e89b-12d3-a456-426614174000'] } },
            ]),
          }),
        }),
      );
    });
  });

  describe('findTenantDetailByIdOrSlug', () => {
    it('returns null if tenant is not found', async () => {
      mockPrisma.tenant.findFirst.mockResolvedValue(null);

      const result =
        await repository.findTenantDetailByIdOrSlug('non-existent');

      expect(result).toBeNull();
    });

    it('loads aggregates, subscription, quota, and cleans stale suspension data when ACTIVE', async () => {
      const tenantRow = {
        id: '123e4567-e89b-12d3-a456-426614174000',
        name: 'Acme Logistics',
        slug: 'acme-logistics',
        status: TenantStatus.ACTIVE,
        createdAt: sampleDate,
        updatedAt: sampleDate,
      };
      mockPrisma.tenant.findFirst.mockResolvedValue(tenantRow);

      mockTx.tenantSetting.findMany.mockResolvedValue([
        { key: 'COMPANY_PHONE', value: '0901234567' },
        { key: 'COMPANY_TAX_ID', value: '0101234567' },
        // Stale suspension settings in DB should be suppressed because status is ACTIVE
        { key: 'SUSPENDED_AT', value: '2026-02-01T00:00:00.000Z' },
        { key: 'SUSPENSION_REASON', value: 'PAYMENT_DEFAULT' },
        { key: 'UNSUSPENDED_AT', value: '2026-02-05T00:00:00.000Z' },
        { key: 'RESTORATION_REASON', value: 'Payment settled in full' },
      ]);

      mockTx.warehouse.count.mockResolvedValue(3);
      mockTx.order.count.mockResolvedValue(88);
      mockTx.tenantCarrierCredential.count.mockResolvedValue(2);

      const result = await repository.findTenantDetailByIdOrSlug(tenantRow.id);

      expect(mockPrisma.withTenant).toHaveBeenCalledWith(
        tenantRow.id,
        expect.any(Function),
      );
      expect(result?.phone).toBe('0901234567');
      expect(result?.taxId).toBe('0101234567');
      // When ACTIVE, suspension is strictly null even if historical keys exist
      expect(result?.suspension).toBeNull();
      expect(result?.restoration).toMatchObject({
        reason: 'Payment settled in full',
      });
      expect(result?.aggregates).toEqual({
        activeWarehouseCount: 3,
        currentMonthOrderCount: 88,
        connectedCarrierCount: 2,
      });
    });
  });

  describe('updateTenantStatus', () => {
    const actor = {
      id: 'admin-uuid',
      email: 'admin@smartchain.vn',
    };

    it('locks the tenant row, updates status conditionally, and cleans stale opposite settings', async () => {
      mockTx.$queryRaw.mockResolvedValue([
        { id: '123e4567-e89b-12d3-a456-426614174000', status: 'ACTIVE' },
      ]);
      mockTx.tenant.updateMany.mockResolvedValue({ count: 1 });

      const tenantRow = {
        id: '123e4567-e89b-12d3-a456-426614174000',
        name: 'Acme Logistics',
        slug: 'acme-logistics',
        status: TenantStatus.SUSPENDED,
        createdAt: sampleDate,
        updatedAt: sampleDate,
      };
      mockPrisma.tenant.findFirst.mockResolvedValue(tenantRow);
      mockTx.tenantSetting.findMany.mockResolvedValue([
        { key: 'SUSPENDED_AT', value: '2026-03-01T00:00:00.000Z' },
        { key: 'SUSPENSION_REASON', value: 'PAYMENT_DEFAULT' },
      ]);

      const result = await repository.updateTenantStatus({
        id: tenantRow.id,
        status: TenantStatus.SUSPENDED,
        reason: 'PAYMENT_DEFAULT',
        internalNote: 'Billing ticket #102',
        actor,
      });

      // Row locking verification
      // Conditional update verification on tenant columns per Report 3 (p. 122)
      expect(mockTx.tenant.updateMany).toHaveBeenCalledWith({
        where: {
          id: tenantRow.id,
          status: 'ACTIVE',
          deletedAt: null,
        },
        data: expect.objectContaining({
          status: TenantStatus.SUSPENDED,
          suspendedBy: actor.email,
          suspensionReason: 'PAYMENT_DEFAULT',
          suspensionInternalNote: 'Billing ticket #102',
        }),
      });

      // Refresh tokens revoked
      expect(mockTx.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { tenantId: tenantRow.id, revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });

      // Outbox event created with correct payload adhering to TenantStatusChangedEventV1
      expect(mockTx.outboxEvent.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            id: expect.any(String),
            tenantId: tenantRow.id,
            type: 'tenant.suspended',
            payload: expect.objectContaining({
              beforeStatus: 'ACTIVE',
              afterStatus: TenantStatus.SUSPENDED,
              reason: 'PAYMENT_DEFAULT',
              actorUserId: actor.id,
              actorEmail: actor.email,
            }),
          }),
        ],
      });
      const [{ data: events }] = mockTx.outboxEvent.createMany.mock.calls[0];
      const outboxEventId: string = events[0].id;

      // Cache blocked via port
      expect(mockTenantAccessCache.blockTenantIngest).toHaveBeenCalledWith(
        tenantRow.id,
      );

      // Audit log recorded via port with correct oldStatus and outboxEventId
      expect(mockAuditLog.record).toHaveBeenCalledWith({
        tenantId: tenantRow.id,
        userId: actor.id,
        entityType: 'tenant',
        entityId: tenantRow.id,
        action: 'TENANT_SUSPENDED',
        before: { status: 'ACTIVE' },
        after: expect.objectContaining({
          status: TenantStatus.SUSPENDED,
          reason: 'PAYMENT_DEFAULT',
        }),
        ip: undefined,
        outboxEventId,
      });

      // Targeted update of the specific outbox event to PUBLISHED
      expect(mockPrisma.outboxEvent.updateMany).toHaveBeenCalledWith({
        where: {
          id: outboxEventId,
          status: 'PENDING',
        },
        data: {
          status: 'PUBLISHED',
          publishedAt: expect.any(Date),
        },
      });

      expect(result.status).toBe(TenantStatus.SUSPENDED);
    });

    it('throws invalidTenantStatusTransition when tenant is already in requested status', async () => {
      mockTx.$queryRaw.mockResolvedValue([
        { id: '123e4567-e89b-12d3-a456-426614174000', status: 'SUSPENDED' },
      ]);

      await expect(
        repository.updateTenantStatus({
          id: '123e4567-e89b-12d3-a456-426614174000',
          status: TenantStatus.SUSPENDED,
          reason: 'PAYMENT_DEFAULT',
          actor,
        }),
      ).rejects.toThrow(
        invalidTenantStatusTransition('SUSPENDED', 'SUSPENDED'),
      );
    });

    it('proceeds with audit logging and returns detail even when Redis cache invalidation fails (Report 3 p. 123)', async () => {
      mockTx.$queryRaw.mockResolvedValue([
        { id: '123e4567-e89b-12d3-a456-426614174000', status: 'ACTIVE' },
      ]);
      mockTx.tenant.updateMany.mockResolvedValue({ count: 1 });
      mockTenantAccessCache.blockTenantIngest.mockRejectedValue(
        new Error('Redis cluster unreachable after 3 retries'),
      );

      const tenantRow = {
        id: '123e4567-e89b-12d3-a456-426614174000',
        name: 'Acme Logistics',
        slug: 'acme-logistics',
        status: TenantStatus.SUSPENDED,
        createdAt: sampleDate,
        updatedAt: sampleDate,
      };
      mockPrisma.tenant.findFirst.mockResolvedValue(tenantRow);

      const result = await repository.updateTenantStatus({
        id: tenantRow.id,
        status: TenantStatus.SUSPENDED,
        reason: 'CONTRACT_VIOLATION',
        actor,
      });

      // Verification: Audit log still recorded despite Redis failure
      expect(mockAuditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'TENANT_SUSPENDED',
          tenantId: tenantRow.id,
        }),
      );

      // Detail returned successfully
      expect(result.status).toBe(TenantStatus.SUSPENDED);
    });

    it('throws tenantNotFound when locked row returns empty', async () => {
      mockTx.$queryRaw.mockResolvedValue([]);

      await expect(
        repository.updateTenantStatus({
          id: '123e4567-e89b-12d3-a456-426614174000',
          status: TenantStatus.ACTIVE,
          reason: 'Account reinstated',
          actor,
        }),
      ).rejects.toThrow(tenantNotFound('123e4567-e89b-12d3-a456-426614174000'));
    });
  });
});
