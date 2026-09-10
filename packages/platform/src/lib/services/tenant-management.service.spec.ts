import type { PrismaService } from '@smartchain/db';

import { TenantManagementService } from './tenant-management.service';

describe('TenantManagementService', () => {
  let service: TenantManagementService;
  let mockPrisma: {
    tenant: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      update: jest.Mock;
    };
  };

  const sampleDate = new Date('2026-01-01T00:00:00.000Z');

  const createMockTenant = (overrides = {}) => ({
    id: '123e4567-e89b-12d3-a456-426614174000',
    name: 'Acme Logistics',
    slug: 'acme-logistics',
    status: 'ACTIVE' as const,
    createdAt: sampleDate,
    updatedAt: sampleDate,
    deletedAt: null,
    settings: [
      {
        id: 'set-1',
        tenantId: '123e4567-e89b-12d3-a456-426614174000',
        key: 'COMPANY_PHONE',
        value: '0901234567',
        createdAt: sampleDate,
        updatedAt: sampleDate,
        deletedAt: null,
      },
      {
        id: 'set-2',
        tenantId: '123e4567-e89b-12d3-a456-426614174000',
        key: 'COMPANY_TAX_ID',
        value: '0101234567',
        createdAt: sampleDate,
        updatedAt: sampleDate,
        deletedAt: null,
      },
    ],
    subscriptions: [
      {
        id: 'sub-1',
        tenantId: '123e4567-e89b-12d3-a456-426614174000',
        planId: 'plan-1',
        status: 'ACTIVE' as const,
        startDate: sampleDate,
        endDate: null,
        createdAt: sampleDate,
        updatedAt: sampleDate,
        plan: {
          id: 'plan-1',
          code: 'PRO',
          name: 'Professional',
          orderQuota: 10000,
          apiCallQuota: 100000,
          createdAt: sampleDate,
          updatedAt: sampleDate,
          deletedAt: null,
        },
      },
    ],
    usageCounters: [
      {
        id: 'usage-1',
        tenantId: '123e4567-e89b-12d3-a456-426614174000',
        period: '2026-09',
        orderCount: 150,
        apiCallCount: 3200,
        createdAt: sampleDate,
        updatedAt: sampleDate,
      },
    ],
    users: [
      {
        id: 'user-1',
        email: 'admin@acme.com',
        fullName: 'Admin User',
        status: 'ACTIVE' as const,
        lastLoginAt: sampleDate,
        createdAt: sampleDate,
      },
    ],
    _count: {
      users: 3,
      warehouses: 2,
      orders: 45,
    },
    ...overrides,
  });

  beforeEach(() => {
    mockPrisma = {
      tenant: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
    };

    service = new TenantManagementService(
      mockPrisma as unknown as PrismaService,
    );
  });

  describe('listTenants', () => {
    it('returns paginated tenants when records exist without next page', async () => {
      const tenant = createMockTenant();
      mockPrisma.tenant.findMany.mockResolvedValue([tenant]);

      const result = await service.listTenants({ limit: 10 } as any);

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        id: tenant.id,
        name: 'Acme Logistics',
        slug: 'acme-logistics',
        status: 'ACTIVE',
        phone: '0901234567',
        taxId: '0101234567',
        subscription: {
          planCode: 'PRO',
          planName: 'Professional',
          status: 'ACTIVE',
        },
        stats: {
          userCount: 3,
          warehouseCount: 2,
          orderCount: 45,
        },
      });
      expect(result.pagination).toEqual({
        limit: 10,
        hasNext: false,
        nextCursor: null,
      });
      expect(mockPrisma.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 11,
          skip: 0,
        }),
      );
    });

    it('returns hasNext true and nextCursor when extra record is fetched', async () => {
      const t1 = createMockTenant({ id: 'uuid-1' });
      const t2 = createMockTenant({ id: 'uuid-2' });
      const t3 = createMockTenant({ id: 'uuid-3' }); // 3rd item indicates next page for limit = 2
      mockPrisma.tenant.findMany.mockResolvedValue([t1, t2, t3]);

      const result = await service.listTenants({ limit: 2 } as any);

      expect(result.items).toHaveLength(2);
      expect(result.pagination.hasNext).toBe(true);
      expect(result.pagination.nextCursor).toBe('uuid-2');
    });

    it('applies search filter across name, slug, and settings', async () => {
      mockPrisma.tenant.findMany.mockResolvedValue([]);

      await service.listTenants({ search: 'acme', limit: 10 } as any);

      expect(mockPrisma.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            deletedAt: null,
            OR: [
              { name: { contains: 'acme', mode: 'insensitive' } },
              { slug: { contains: 'acme', mode: 'insensitive' } },
              {
                settings: {
                  some: {
                    key: { in: ['COMPANY_PHONE', 'COMPANY_TAX_ID'] },
                    value: { contains: 'acme', mode: 'insensitive' },
                    deletedAt: null,
                  },
                },
              },
            ],
          }),
        }),
      );
    });

    it('applies status filter when status is provided', async () => {
      mockPrisma.tenant.findMany.mockResolvedValue([]);

      await service.listTenants({ status: 'SUSPENDED', limit: 10 } as any);

      expect(mockPrisma.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            deletedAt: null,
            status: 'SUSPENDED',
          }),
        }),
      );
    });

    it('returns empty items and null nextCursor when no tenants match query', async () => {
      mockPrisma.tenant.findMany.mockResolvedValue([]);

      const result = await service.listTenants({ limit: 10 } as any);

      expect(result.items).toEqual([]);
      expect(result.pagination).toEqual({
        limit: 10,
        hasNext: false,
        nextCursor: null,
      });
    });

    it('applies skip 1 and cursor pointer when cursor is passed in query', async () => {
      mockPrisma.tenant.findMany.mockResolvedValue([]);

      await service.listTenants({
        cursor: '123e4567-e89b-12d3-a456-426614174099',
        limit: 10,
      } as any);

      expect(mockPrisma.tenant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 11,
          skip: 1,
          cursor: { id: '123e4567-e89b-12d3-a456-426614174099' },
        }),
      );
    });

    it('safely handles tenant with empty relations and missing optional settings', async () => {
      const bareTenant = createMockTenant({
        settings: [],
        subscriptions: [],
        _count: { users: 0, warehouses: 0, orders: 0 },
      });
      mockPrisma.tenant.findMany.mockResolvedValue([bareTenant]);

      const result = await service.listTenants({ limit: 10 } as any);

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        phone: null,
        taxId: null,
        subscription: {
          planCode: null,
          planName: null,
          status: null,
          startDate: null,
          endDate: null,
        },
        stats: {
          userCount: 0,
          warehouseCount: 0,
          orderCount: 0,
        },
      });
    });
  });

  describe('getTenantByIdOrSlug', () => {
    it('returns tenant detail when found by UUID', async () => {
      const tenant = createMockTenant();
      mockPrisma.tenant.findFirst.mockResolvedValue(tenant);

      const result = await service.getTenantByIdOrSlug(
        '123e4567-e89b-12d3-a456-426614174000',
      );

      expect(result.id).toBe(tenant.id);
      expect(result.settings).toHaveLength(2);
      expect(result.users).toHaveLength(1);
      expect(result.users[0]).toMatchObject({
        email: 'admin@acme.com',
        fullName: 'Admin User',
      });
      expect(result.subscriptions).toHaveLength(1);
      expect(result.subscriptions[0]).toMatchObject({
        planCode: 'PRO',
        orderQuota: 10000,
      });
      expect(result.usageCounters).toHaveLength(1);
      expect(result.usageCounters[0]).toMatchObject({
        period: '2026-09',
        orderCount: 150,
      });
    });

    it('returns tenant detail when found by slug', async () => {
      const tenant = createMockTenant();
      mockPrisma.tenant.findFirst.mockResolvedValue(tenant);

      const result = await service.getTenantByIdOrSlug('acme-logistics');

      expect(result.slug).toBe('acme-logistics');
      expect(mockPrisma.tenant.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            deletedAt: null,
            slug: 'acme-logistics',
          },
        }),
      );
    });

    it('rejects with PLATFORM.TENANT_NOT_FOUND when tenant does not exist', async () => {
      mockPrisma.tenant.findFirst.mockResolvedValue(null);

      await expect(
        service.getTenantByIdOrSlug('non-existent-tenant'),
      ).rejects.toMatchObject({
        code: 'PLATFORM.TENANT_NOT_FOUND',
        category: 'NOT_FOUND',
      });
    });
  });

  describe('updateTenantStatus', () => {
    it('updates status and returns summary when tenant exists', async () => {
      const tenant = createMockTenant();
      const updatedTenant = createMockTenant({ status: 'SUSPENDED' });

      mockPrisma.tenant.findFirst.mockResolvedValue(tenant);
      mockPrisma.tenant.update.mockResolvedValue(updatedTenant);

      const result = await service.updateTenantStatus(
        tenant.id,
        'SUSPENDED' as any,
      );

      expect(result.status).toBe('SUSPENDED');
      expect(mockPrisma.tenant.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: tenant.id },
          data: { status: 'SUSPENDED' },
        }),
      );
    });

    it('rejects with PLATFORM.TENANT_NOT_FOUND when tenant does not exist', async () => {
      mockPrisma.tenant.findFirst.mockResolvedValue(null);

      await expect(
        service.updateTenantStatus('invalid-id', 'SUSPENDED' as any),
      ).rejects.toMatchObject({
        code: 'PLATFORM.TENANT_NOT_FOUND',
        category: 'NOT_FOUND',
      });
      expect(mockPrisma.tenant.update).not.toHaveBeenCalled();
    });
  });
});
