import { Reflector } from '@nestjs/core';
import type { TenantManagementService } from '@smartchain/platform';

import { PlatformTenantsController } from './platform-tenants.controller';

describe('PlatformTenantsController', () => {
  let controller: PlatformTenantsController;
  let mockTenantService: {
    listTenants: jest.Mock;
    getTenantByIdOrSlug: jest.Mock;
    updateTenantStatus: jest.Mock;
  };

  beforeEach(() => {
    mockTenantService = {
      listTenants: jest.fn(),
      getTenantByIdOrSlug: jest.fn(),
      updateTenantStatus: jest.fn(),
    };

    controller = new PlatformTenantsController(
      mockTenantService as unknown as TenantManagementService,
    );
  });

  it('has SUPER_ADMIN role required on the controller class', () => {
    const reflector = new Reflector();
    const roles = reflector.get<string[]>(
      'iam.roles',
      PlatformTenantsController,
    );

    expect(roles).toContain('SUPER_ADMIN');
  });

  describe('listTenants', () => {
    it('delegates to tenantService.listTenants with query dto', async () => {
      const expectedResponse = {
        items: [],
        pagination: { limit: 10, hasNext: false, nextCursor: null },
      };
      mockTenantService.listTenants.mockResolvedValue(expectedResponse);

      const query = {
        limit: 10,
        search: 'test',
        sortBy: 'createdAt' as const,
        sortOrder: 'desc' as const,
      };
      const result = await controller.listTenants(query as any);

      expect(result).toBe(expectedResponse);
      expect(mockTenantService.listTenants).toHaveBeenCalledWith(query);
    });
  });

  describe('getTenantDetail', () => {
    it('delegates to tenantService.getTenantByIdOrSlug with param', async () => {
      const expectedDetail = { id: 'uuid-1', name: 'Acme', slug: 'acme' };
      mockTenantService.getTenantByIdOrSlug.mockResolvedValue(expectedDetail);

      const result = await controller.getTenantDetail({ idOrSlug: 'uuid-1' });

      expect(result).toBe(expectedDetail);
      expect(mockTenantService.getTenantByIdOrSlug).toHaveBeenCalledWith(
        'uuid-1',
      );
    });
  });

  describe('updateTenantStatus', () => {
    it('delegates to tenantService.updateTenantStatus with id, status, and audit context', async () => {
      const expectedSummary = { id: 'uuid-1', status: 'SUSPENDED' };
      mockTenantService.updateTenantStatus.mockResolvedValue(expectedSummary);

      const mockUser = {
        userId: 'admin-uuid-1',
        email: 'admin@smartchain.vn',
      };
      const mockReq = {
        ip: '127.0.0.1',
        headers: { 'x-request-id': 'req-999' },
      };

      const result = await controller.updateTenantStatus(
        'uuid-1',
        { status: 'SUSPENDED' as any },
        mockUser as any,
        mockReq as any,
      );

      expect(result).toBe(expectedSummary);
      expect(mockTenantService.updateTenantStatus).toHaveBeenCalledWith(
        'uuid-1',
        'SUSPENDED',
        expect.objectContaining({
          actorId: 'admin-uuid-1',
          actorEmail: 'admin@smartchain.vn',
          requestId: 'req-999',
          ip: '127.0.0.1',
        }),
      );
    });
  });
});
