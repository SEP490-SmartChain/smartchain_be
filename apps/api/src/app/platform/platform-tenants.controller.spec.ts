import { Reflector } from '@nestjs/core';
import { TenantStatus } from '@prisma/client';
import type { Request } from 'express';

import {
  type AuthPrincipal,
  type TenantDetailResponseDto,
  type TenantListQueryDto,
  type TenantManagementService,
  type TenantSummaryResponseDto,
  type UpdateTenantStatusDto,
} from '@smartchain/iam';
import type { CursorPaginatedData } from '@smartchain/shared';

import type { HttpRequestContext } from '../common/http/request-context';
import { PlatformTenantsController } from './platform-tenants.controller';

describe('PlatformTenantsController', () => {
  let controller: PlatformTenantsController;
  let mockTenantService: jest.Mocked<
    Pick<
      TenantManagementService,
      'listTenants' | 'getTenantByIdOrSlug' | 'updateTenantStatus'
    >
  >;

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
      const expectedResponse: CursorPaginatedData<TenantSummaryResponseDto> = {
        items: [],
        pagination: { limit: 10, hasNext: false, nextCursor: null },
      };
      mockTenantService.listTenants.mockResolvedValue(expectedResponse);

      const query: TenantListQueryDto = {
        limit: 10,
        search: 'test',
        sortBy: 'createdAt',
        sortOrder: 'desc',
      };
      const result = await controller.listTenants(query);

      expect(result).toBe(expectedResponse);
      expect(mockTenantService.listTenants).toHaveBeenCalledWith(query);
    });
  });

  describe('getTenantDetail', () => {
    it('delegates to tenantService.getTenantByIdOrSlug with param', async () => {
      const expectedDetail = {
        id: 'uuid-1',
        name: 'Acme',
        slug: 'acme',
        status: TenantStatus.ACTIVE,
        adminEmail: 'admin@acme.com',
        phone: null,
        taxId: null,
        subscription: {
          planCode: 'PRO',
          planName: 'Professional',
          status: 'ACTIVE',
          startDate: '2026-01-01T00:00:00.000Z',
          endDate: null,
        },
        quota: {
          ordersUsed: 100,
          ordersTotal: 10000,
          apiCallsUsed: 500,
          apiCallsTotal: 50000,
        },
        suspension: null,
        restoration: null,
        aggregates: {
          activeWarehouseCount: 1,
          currentMonthOrderCount: 10,
          connectedCarrierCount: 2,
        },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };
      mockTenantService.getTenantByIdOrSlug.mockResolvedValue(expectedDetail);

      const result = await controller.getTenantDetail({ idOrSlug: 'uuid-1' });

      expect(result).toBe(expectedDetail);
      expect(mockTenantService.getTenantByIdOrSlug).toHaveBeenCalledWith(
        'uuid-1',
      );
    });
  });

  describe('updateTenantStatus', () => {
    it('delegates to tenantService.updateTenantStatus with id, dto, and audit context', async () => {
      const expectedDetail: TenantDetailResponseDto = {
        id: 'uuid-1',
        name: 'Acme',
        slug: 'acme',
        status: TenantStatus.SUSPENDED,
        adminEmail: 'admin@acme.com',
        phone: null,
        taxId: null,
        subscription: {
          planCode: 'PRO',
          planName: 'Professional',
          status: 'ACTIVE',
          startDate: '2026-01-01T00:00:00.000Z',
          endDate: null,
        },
        quota: {
          ordersUsed: 100,
          ordersTotal: 10000,
          apiCallsUsed: 500,
          apiCallsTotal: 50000,
        },
        suspension: {
          suspendedAt: '2026-02-01T00:00:00.000Z',
          suspendedBy: 'admin@smartchain.vn',
          reason: 'Overdue billing for 60 days',
          internalNote: 'Internal case #1234',
        },
        restoration: null,
        aggregates: {
          activeWarehouseCount: 1,
          currentMonthOrderCount: 10,
          connectedCarrierCount: 2,
        },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-02-01T00:00:00.000Z',
      };
      mockTenantService.updateTenantStatus.mockResolvedValue(expectedDetail);

      const mockUser: AuthPrincipal = {
        userId: 'admin-uuid-1',
        tenantId: null,
        email: 'admin@smartchain.vn',
        fullName: 'Super Admin',
        roles: ['SUPER_ADMIN'],
        permissions: ['*'],
        sessionId: 'session-uuid-1',
      };

      const mockReq = {
        ip: '127.0.0.1',
        headers: { 'x-request-id': 'req-999' },
        socket: { remoteAddress: '127.0.0.1' },
      } as unknown as Request & HttpRequestContext;

      const dto: UpdateTenantStatusDto = {
        status: TenantStatus.SUSPENDED,
        reason: 'Overdue billing for 60 days',
        internalNote: 'Internal case #1234',
      };

      const result = await controller.updateTenantStatus(
        'uuid-1',
        dto,
        mockUser,
        mockReq,
      );

      expect(result).toBe(expectedDetail);
      expect(mockTenantService.updateTenantStatus).toHaveBeenCalledWith(
        'uuid-1',
        dto,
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
