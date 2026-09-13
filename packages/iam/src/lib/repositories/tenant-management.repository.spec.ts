import 'reflect-metadata';

import type { ConfigService } from '@nestjs/config';
import { TenantStatus } from '@prisma/client';
import type { PrismaService } from '@smartchain/db';

import {
  invalidTenantStatusTransition,
  tenantNotFound,
} from '../domain/tenant-management.errors';
import { TenantManagementRepository } from './tenant-management.repository';

describe('TenantManagementRepository', () => {
  let repository: TenantManagementRepository;
  let mockPrisma: {
    tenant: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      update: jest.Mock;
    };
    user: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
    };
    tenantSubscription: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
    };
    tenantUsageCounter: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
    };
    withTenant: jest.Mock;
    $transaction: jest.Mock;
  };

  let mockConfig: {
    get: jest.Mock;
  };

  const sampleDate = new Date('2026-01-01T00:00:00.000Z');

  let mockTx: {
    tenant: {
      findFirst: jest.Mock;
      update: jest.Mock;
    };
    tenantSetting: {
      findMany: jest.Mock;
      upsert: jest.Mock;
    };
    tenantSubscription: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
    };
    tenantUsageCounter: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
    };
    user: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
      count: jest.Mock;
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
      create: jest.Mock;
    };
  };

  beforeEach(() => {
    mockTx = {
      tenant: {
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      tenantSetting: {
        findMany: jest.fn().mockResolvedValue([
          { key: 'COMPANY_PHONE', value: '0901234567' },
          { key: 'COMPANY_TAX_ID', value: '0101234567' },
        ]),
        upsert: jest.fn().mockResolvedValue({ id: 'setting-1' }),
      },
      tenantSubscription: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'sub-1',
          status: 'ACTIVE',
          startDate: sampleDate,
          endDate: null,
          plan: {
            code: 'PRO',
            name: 'Professional',
            orderQuota: 10000,
            apiCallQuota: 100000,
          },
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      tenantUsageCounter: {
        findFirst: jest.fn().mockResolvedValue({
          period: '2026-09',
          orderCount: 150,
          apiCallCount: 3200,
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue({
          email: 'admin@acme.com',
        }),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(3),
      },
      warehouse: {
        count: jest.fn().mockResolvedValue(2),
      },
      order: {
        count: jest.fn().mockResolvedValue(45),
      },
      tenantCarrierCredential: {
        count: jest.fn().mockResolvedValue(3),
      },
      refreshToken: {
        updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      outboxEvent: {
        create: jest.fn().mockResolvedValue({ id: 'event-1' }),
      },
    };

    mockPrisma = {
      tenant: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          {
            tenantId: '123e4567-e89b-12d3-a456-426614174000',
            email: 'admin@acme.com',
            roles: [{ role: { code: 'TENANT_ADMIN' } }],
            createdAt: sampleDate,
          },
        ]),
        findFirst: jest.fn().mockResolvedValue({
          email: 'admin@acme.com',
        }),
      },
      tenantSubscription: {
        findMany: jest.fn().mockResolvedValue([
          {
            tenantId: '123e4567-e89b-12d3-a456-426614174000',
            status: 'ACTIVE',
            plan: {
              code: 'PRO',
              name: 'Professional',
              orderQuota: 10000,
              apiCallQuota: 100000,
            },
            startDate: sampleDate,
            endDate: null,
          },
        ]),
        findFirst: jest.fn(),
      },
      tenantUsageCounter: {
        findMany: jest.fn().mockResolvedValue([
          {
            tenantId: '123e4567-e89b-12d3-a456-426614174000',
            orderCount: 120,
            apiCallCount: 4500,
          },
        ]),
        findFirst: jest.fn(),
      },
      withTenant: jest
        .fn()
        .mockImplementation((_tenantId, callback) => callback(mockTx)),
      $transaction: jest
        .fn()
        .mockImplementation((callback) => callback(mockTx)),
    };

    mockConfig = {
      get: jest.fn().mockReturnValue(undefined),
    };

    repository = new TenantManagementRepository(
      mockPrisma as unknown as PrismaService,
      mockConfig as unknown as ConfigService,
    );
  });

  describe('findPaginatedTenants', () => {
    it('queries tenants with deterministic tie-breaker and batches relations', async () => {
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

      const result = await repository.findPaginatedTenants({
        limit: 10,
        sortBy: 'createdAt',
        sortOrder: 'desc',
      });

      expect(mockPrisma.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 11,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
      );

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        id: tenantRow.id,
        name: 'Acme Logistics',
        adminEmail: 'admin@acme.com',
        subscription: expect.objectContaining({ planCode: 'PRO' }),
        quota: expect.objectContaining({
          ordersUsed: 120,
          ordersTotal: 10000,
        }),
      });
      expect(result.hasNext).toBe(false);
      expect(result.nextCursor).toBeNull();
    });

    it('filters by date range when registeredFrom or registeredTo is provided', async () => {
      mockPrisma.tenant.findMany.mockResolvedValue([]);

      await repository.findPaginatedTenants({
        limit: 20,
        registeredFrom: '2026-01-01T00:00:00.000Z',
        registeredTo: '2026-06-30T23:59:59.999Z',
      });

      expect(mockPrisma.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            createdAt: {
              gte: new Date('2026-01-01T00:00:00.000Z'),
              lte: new Date('2026-06-30T23:59:59.999Z'),
            },
          }),
        }),
      );
    });

    it('handles pagination nextCursor when rows exceed limit', async () => {
      const rows = [
        {
          id: 'uuid-1',
          name: 'T1',
          slug: 't1',
          status: TenantStatus.ACTIVE,
          createdAt: sampleDate,
          updatedAt: sampleDate,
          deletedAt: null,
        },
        {
          id: 'uuid-2',
          name: 'T2',
          slug: 't2',
          status: TenantStatus.ACTIVE,
          createdAt: sampleDate,
          updatedAt: sampleDate,
          deletedAt: null,
        },
      ];

      mockPrisma.tenant.findMany.mockResolvedValue(rows);

      const result = await repository.findPaginatedTenants({ limit: 1 });

      expect(result.items).toHaveLength(1);
      expect(result.hasNext).toBe(true);
      expect(result.nextCursor).toBe('uuid-1');
    });
  });

  describe('findTenantDetailByIdOrSlug', () => {
    it('returns null if tenant is not found in database', async () => {
      mockPrisma.tenant.findFirst.mockResolvedValue(null);

      const result =
        await repository.findTenantDetailByIdOrSlug('non-existent');

      expect(result).toBeNull();
      expect(mockPrisma.withTenant).not.toHaveBeenCalled();
    });

    it('loads aggregates, subscription, quota, and metadata inside withTenant context', async () => {
      const tenantRow = {
        id: '123e4567-e89b-12d3-a456-426614174000',
        name: 'Acme Logistics',
        slug: 'acme-logistics',
        status: TenantStatus.ACTIVE,
        createdAt: sampleDate,
        updatedAt: sampleDate,
        deletedAt: null,
      };

      mockPrisma.tenant.findFirst.mockResolvedValue(tenantRow);

      const result =
        await repository.findTenantDetailByIdOrSlug('acme-logistics');

      expect(mockPrisma.withTenant).toHaveBeenCalledWith(
        tenantRow.id,
        expect.any(Function),
      );

      expect(result).not.toBeNull();
      expect(result?.id).toBe(tenantRow.id);
      expect(result?.adminEmail).toBe('admin@acme.com');
      expect(result?.aggregates.activeWarehouseCount).toBe(2);
      expect(result?.aggregates.currentMonthOrderCount).toBe(45);
      expect(result?.aggregates.connectedCarrierCount).toBe(3);
      expect(result?.quota.ordersUsed).toBe(150);
      expect(result?.quota.ordersTotal).toBe(10000);
    });
  });

  describe('updateTenantStatus', () => {
    const tenantId = '123e4567-e89b-12d3-a456-426614174000';
    const actor = {
      id: 'admin-1',
      email: 'admin@smartchain.vn',
    };
    const context = {
      requestId: 'req-1',
      ip: '127.0.0.1',
    };

    it('transitions to SUSPENDED: updates status, upserts suspension keys, revokes refresh tokens, and emits outbox event', async () => {
      const existing = {
        id: tenantId,
        status: TenantStatus.ACTIVE,
        deletedAt: null,
      };

      mockTx.tenant.findFirst.mockResolvedValue(existing);
      mockTx.tenant.update.mockResolvedValue({
        ...existing,
        name: 'Acme',
        slug: 'acme',
        status: TenantStatus.SUSPENDED,
        createdAt: sampleDate,
        updatedAt: sampleDate,
      });

      mockPrisma.tenant.findFirst.mockResolvedValue({
        id: tenantId,
        name: 'Acme',
        slug: 'acme',
        status: TenantStatus.SUSPENDED,
        createdAt: sampleDate,
        updatedAt: sampleDate,
        deletedAt: null,
      });

      const result = await repository.updateTenantStatus({
        id: tenantId,
        status: TenantStatus.SUSPENDED,
        reason: 'Payment defaulted for 60 days',
        internalNote: 'Internal escalation note',
        actor,
        context,
      });

      expect(mockPrisma.withTenant).toHaveBeenCalledWith(
        tenantId,
        expect.any(Function),
      );

      expect(mockTx.tenant.update).toHaveBeenCalledWith({
        where: { id: tenantId },
        data: { status: TenantStatus.SUSPENDED },
      });

      // Assert suspension settings upserted
      expect(mockTx.tenantSetting.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            tenantId_key: { tenantId, key: 'SUSPENSION_REASON' },
          },
          create: expect.objectContaining({
            value: 'Payment defaulted for 60 days',
          }),
        }),
      );

      // Assert refresh tokens revoked
      expect(mockTx.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { tenantId, revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });

      // Assert outbox event created
      expect(mockTx.outboxEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tenantId,
          aggregateType: 'TENANT',
          aggregateId: tenantId,
          type: 'tenant.suspended',
          payload: expect.objectContaining({
            oldStatus: TenantStatus.ACTIVE,
            newStatus: TenantStatus.SUSPENDED,
            reason: 'Payment defaulted for 60 days',
            actorId: 'admin-1',
          }),
        }),
      });

      expect(result.status).toBe(TenantStatus.SUSPENDED);
    });

    it('throws invalidTenantStatusTransition when transitioning to the same status', async () => {
      mockTx.tenant.findFirst.mockResolvedValue({
        id: tenantId,
        status: TenantStatus.ACTIVE,
        deletedAt: null,
      });

      await expect(
        repository.updateTenantStatus({
          id: tenantId,
          status: TenantStatus.ACTIVE,
          reason: 'Valid restoration reason of at least 10 chars',
          actor,
        }),
      ).rejects.toThrow(
        invalidTenantStatusTransition(TenantStatus.ACTIVE, TenantStatus.ACTIVE),
      );

      expect(mockTx.tenant.update).not.toHaveBeenCalled();
    });

    it('throws tenantNotFound when tenant does not exist', async () => {
      mockTx.tenant.findFirst.mockResolvedValue(null);

      await expect(
        repository.updateTenantStatus({
          id: 'missing-id',
          status: TenantStatus.SUSPENDED,
          reason: 'Valid suspension reason',
          actor,
        }),
      ).rejects.toThrow(tenantNotFound('missing-id'));
    });
  });
});
