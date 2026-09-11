import 'reflect-metadata';

import { tenantNotFound } from '../domain/platform.errors';
import type { PlatformTenantRepository } from '../repositories/platform-tenant.repository';
import { TenantManagementService } from './tenant-management.service';

describe('TenantManagementService', () => {
  let service: TenantManagementService;
  let mockRepository: {
    findPaginatedTenants: jest.Mock;
    findTenantDetailByIdOrSlug: jest.Mock;
    updateTenantStatus: jest.Mock;
  };

  const sampleDate = new Date('2026-01-01T00:00:00.000Z');

  const createMockSummaryData = (overrides = {}) => ({
    id: '123e4567-e89b-12d3-a456-426614174000',
    name: 'Acme Logistics',
    slug: 'acme-logistics',
    status: 'ACTIVE' as const,
    createdAt: sampleDate,
    updatedAt: sampleDate,
    phone: '0901234567',
    taxId: '0101234567',
    subscription: {
      planCode: 'PRO',
      planName: 'Professional',
      status: 'ACTIVE',
      startDate: sampleDate,
      endDate: null,
    },
    stats: {
      userCount: 3,
      warehouseCount: 2,
      orderCount: 45,
    },
    ...overrides,
  });

  const createMockDetailData = (overrides = {}) => ({
    ...createMockSummaryData(),
    settings: [
      { key: 'COMPANY_PHONE', value: '0901234567' },
      { key: 'COMPANY_TAX_ID', value: '0101234567' },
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
    subscriptions: [
      {
        id: 'sub-1',
        planCode: 'PRO',
        planName: 'Professional',
        status: 'ACTIVE',
        startDate: sampleDate,
        endDate: null,
        orderQuota: 10000,
        apiCallQuota: 100000,
      },
    ],
    usageCounters: [
      {
        period: '2026-09',
        orderCount: 150,
        apiCallCount: 3200,
      },
    ],
    ...overrides,
  });

  beforeEach(() => {
    mockRepository = {
      findPaginatedTenants: jest.fn(),
      findTenantDetailByIdOrSlug: jest.fn(),
      updateTenantStatus: jest.fn(),
    };

    service = new TenantManagementService(
      mockRepository as unknown as PlatformTenantRepository,
    );
  });

  describe('listTenants', () => {
    it('returns cursor-paginated data with mapped summaries', async () => {
      const mockResult = {
        items: [createMockSummaryData()],
        hasNext: false,
        nextCursor: null,
      };
      mockRepository.findPaginatedTenants.mockResolvedValue(mockResult);

      const query = {
        limit: 10,
        sortBy: 'createdAt' as const,
        sortOrder: 'desc' as const,
      };
      const response = await service.listTenants(query);

      expect(mockRepository.findPaginatedTenants).toHaveBeenCalledWith(query);
      expect(response.items).toHaveLength(1);
      expect(response.items[0]?.id).toBe(
        '123e4567-e89b-12d3-a456-426614174000',
      );
      expect(response.items[0]?.createdAt).toBe('2026-01-01T00:00:00.000Z');
      expect(response.pagination).toEqual({
        limit: 10,
        hasNext: false,
        nextCursor: null,
      });
    });

    it('uses specified limit for pagination query', async () => {
      mockRepository.findPaginatedTenants.mockResolvedValue({
        items: [],
        hasNext: false,
        nextCursor: null,
      });

      const response = await service.listTenants({
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'desc',
      });

      expect(mockRepository.findPaginatedTenants).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 20 }),
      );
      expect(response.pagination.limit).toBe(20);
    });
  });

  describe('getTenantByIdOrSlug', () => {
    it('returns mapped detail dto when tenant is found', async () => {
      const mockDetail = createMockDetailData();
      mockRepository.findTenantDetailByIdOrSlug.mockResolvedValue(mockDetail);

      const response = await service.getTenantByIdOrSlug('acme-logistics');

      expect(mockRepository.findTenantDetailByIdOrSlug).toHaveBeenCalledWith(
        'acme-logistics',
      );
      expect(response.id).toBe(mockDetail.id);
      expect(response.settings).toEqual([
        { key: 'COMPANY_PHONE', value: '0901234567' },
        { key: 'COMPANY_TAX_ID', value: '0101234567' },
      ]);
      expect(response.users[0]?.lastLoginAt).toBe('2026-01-01T00:00:00.000Z');
      expect(response.subscriptions[0]?.planCode).toBe('PRO');
      expect(response.usageCounters[0]?.period).toBe('2026-09');
    });

    it('throws tenantNotFound ApplicationError if repository returns null', async () => {
      mockRepository.findTenantDetailByIdOrSlug.mockResolvedValue(null);

      await expect(service.getTenantByIdOrSlug('non-existent')).rejects.toThrow(
        tenantNotFound('non-existent'),
      );
    });
  });

  describe('updateTenantStatus', () => {
    it('delegates to repository and maps result to summary dto', async () => {
      const updatedSummary = createMockSummaryData({ status: 'SUSPENDED' });
      mockRepository.updateTenantStatus.mockResolvedValue(updatedSummary);

      const context = {
        actorId: 'admin-1',
        actorEmail: 'admin@smartchain.vn',
        requestId: 'req-123',
        ip: '127.0.0.1',
      };

      const result = await service.updateTenantStatus(
        '123e4567-e89b-12d3-a456-426614174000',
        'SUSPENDED',
        context,
      );

      expect(mockRepository.updateTenantStatus).toHaveBeenCalledWith(
        '123e4567-e89b-12d3-a456-426614174000',
        'SUSPENDED',
        context,
      );
      expect(result.status).toBe('SUSPENDED');
      expect(result.updatedAt).toBe('2026-01-01T00:00:00.000Z');
    });
  });
});
