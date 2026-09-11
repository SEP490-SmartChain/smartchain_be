import type { PrismaService } from '@smartchain/db';

import { PlatformTenantRepository } from './platform-tenant.repository';

describe('PlatformTenantRepository', () => {
  let repository: PlatformTenantRepository;
  let mockPrisma: {
    tenant: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      update: jest.Mock;
    };
    withTenant: jest.Mock;
    $transaction: jest.Mock;
  };

  const sampleDate = new Date('2026-01-01T00:00:00.000Z');

  let mockTx: {
    tenant: {
      findFirst: jest.Mock;
      update: jest.Mock;
    };
    tenantSetting: {
      findMany: jest.Mock;
    };
    tenantSubscription: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
    };
    tenantUsageCounter: {
      findMany: jest.Mock;
    };
    user: {
      findMany: jest.Mock;
      count: jest.Mock;
    };
    warehouse: {
      count: jest.Mock;
    };
    order: {
      count: jest.Mock;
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
      },
      tenantSubscription: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'sub-1',
          status: 'ACTIVE',
          startDate: sampleDate,
          endDate: null,
          plan: { code: 'PRO', name: 'Professional' },
        }),
        findMany: jest.fn().mockResolvedValue([
          {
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
          },
        ]),
      },
      tenantUsageCounter: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { period: '2026-09', orderCount: 150, apiCallCount: 3200 },
          ]),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'user-1',
            email: 'admin@acme.com',
            fullName: 'Admin',
            status: 'ACTIVE',
            lastLoginAt: sampleDate,
            createdAt: sampleDate,
          },
        ]),
        count: jest.fn().mockResolvedValue(3),
      },
      warehouse: {
        count: jest.fn().mockResolvedValue(2),
      },
      order: {
        count: jest.fn().mockResolvedValue(45),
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
      withTenant: jest
        .fn()
        .mockImplementation((_tenantId, callback) => callback(mockTx)),
      $transaction: jest
        .fn()
        .mockImplementation((callback) => callback(mockTx)),
    };

    repository = new PlatformTenantRepository(
      mockPrisma as unknown as PrismaService,
    );
  });

  describe('findPaginatedTenants', () => {
    it('queries tenants with deterministic tie-breaker and loads relations inside withTenant', async () => {
      const tenantRow = {
        id: '123e4567-e89b-12d3-a456-426614174000',
        name: 'Acme Logistics',
        slug: 'acme-logistics',
        status: 'ACTIVE' as const,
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

      expect(mockPrisma.withTenant).toHaveBeenCalledWith(
        tenantRow.id,
        expect.any(Function),
      );

      expect(mockTx.user.count).toHaveBeenCalledWith({
        where: { deletedAt: null },
      });
      expect(mockTx.warehouse.count).toHaveBeenCalledWith({
        where: { deletedAt: null },
      });

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        id: tenantRow.id,
        name: 'Acme Logistics',
        phone: '0901234567',
        taxId: '0101234567',
        subscription: { planCode: 'PRO', planName: 'Professional' },
        stats: { userCount: 3, warehouseCount: 2, orderCount: 45 },
      });
      expect(result.hasNext).toBe(false);
      expect(result.nextCursor).toBeNull();
    });

    it('handles pagination nextCursor when rows exceed limit', async () => {
      const rows = [
        {
          id: 'uuid-1',
          name: 'T1',
          slug: 't1',
          status: 'ACTIVE' as const,
          createdAt: sampleDate,
          updatedAt: sampleDate,
          deletedAt: null,
        },
        {
          id: 'uuid-2',
          name: 'T2',
          slug: 't2',
          status: 'ACTIVE' as const,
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
    it('returns null if tenant row does not exist', async () => {
      mockPrisma.tenant.findFirst.mockResolvedValue(null);

      const result =
        await repository.findTenantDetailByIdOrSlug('non-existent');

      expect(result).toBeNull();
      expect(mockPrisma.withTenant).not.toHaveBeenCalled();
    });

    it('loads tenant relations within withTenant context and orders usageCounters by period desc', async () => {
      const tenantRow = {
        id: '123e4567-e89b-12d3-a456-426614174000',
        name: 'Acme Logistics',
        slug: 'acme-logistics',
        status: 'ACTIVE' as const,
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

      expect(mockTx.tenantUsageCounter.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { period: 'desc' },
          take: 12,
        }),
      );

      expect(mockTx.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
      );

      expect(result).not.toBeNull();
      expect(result?.id).toBe(tenantRow.id);
      expect(result?.usageCounters).toEqual([
        { period: '2026-09', orderCount: 150, apiCallCount: 3200 },
      ]);
    });
  });

  describe('updateTenantStatus', () => {
    it('executes in withTenant transaction, updates status, and writes outbox event', async () => {
      const tenantId = '123e4567-e89b-12d3-a456-426614174000';
      const existing = {
        id: tenantId,
        status: 'ACTIVE' as const,
        deletedAt: null,
      };

      mockTx.tenant.findFirst.mockResolvedValue(existing);
      mockTx.tenant.update.mockResolvedValue({
        ...existing,
        name: 'Acme',
        slug: 'acme',
        status: 'SUSPENDED' as const,
        createdAt: sampleDate,
        updatedAt: sampleDate,
      });

      const context = {
        actorId: 'admin-1',
        actorEmail: 'admin@smartchain.vn',
        requestId: 'req-1',
        ip: '127.0.0.1',
      };

      const result = await repository.updateTenantStatus(
        tenantId,
        'SUSPENDED',
        context,
      );

      expect(mockPrisma.withTenant).toHaveBeenCalledWith(
        tenantId,
        expect.any(Function),
      );

      expect(mockTx.tenant.update).toHaveBeenCalledWith({
        where: { id: tenantId },
        data: { status: 'SUSPENDED' },
      });

      expect(mockTx.outboxEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tenantId,
          aggregateType: 'TENANT',
          aggregateId: tenantId,
          type: 'tenant.status_changed',
          payload: expect.objectContaining({
            oldStatus: 'ACTIVE',
            newStatus: 'SUSPENDED',
            actorId: 'admin-1',
          }),
        }),
      });

      expect(result.status).toBe('SUSPENDED');
    });

    it('throws invalidTenantStatusTransition when status is identical', async () => {
      const tenantId = '123e4567-e89b-12d3-a456-426614174000';
      mockTx.tenant.findFirst.mockResolvedValue({
        id: tenantId,
        status: 'ACTIVE',
        deletedAt: null,
      });

      await expect(
        repository.updateTenantStatus(tenantId, 'ACTIVE'),
      ).rejects.toThrow('Cannot transition tenant from ACTIVE to ACTIVE');

      expect(mockTx.tenant.update).not.toHaveBeenCalled();
    });
  });
});
