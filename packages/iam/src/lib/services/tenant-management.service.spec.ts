import 'reflect-metadata';

import { TenantStatus } from '@prisma/client';

import {
  invalidDateRange,
  tenantNotFound,
} from '../domain/tenant-management.errors';
import type { TenantListQueryDto } from '../dto/tenant-query.dto';
import {
  SuspensionReasonEnum,
  type UpdateTenantStatusDto,
} from '../dto/update-tenant-status.dto';
import type { TenantNotificationPort } from '../ports/tenant-notification.port';
import type {
  TenantDetailData,
  TenantManagementRepository,
  TenantSummaryData,
} from '../repositories/tenant-management.repository';
import { TenantManagementService } from './tenant-management.service';

describe('TenantManagementService', () => {
  let service: TenantManagementService;
  let mockRepository: jest.Mocked<
    Pick<
      TenantManagementRepository,
      | 'findPaginatedTenants'
      | 'findTenantDetailByIdOrSlug'
      | 'updateTenantStatus'
    >
  >;
  let mockNotificationPort: jest.Mocked<
    Pick<TenantNotificationPort, 'notifyStatusChanged'>
  >;

  const sampleDate = new Date('2026-01-01T00:00:00.000Z');

  const createMockSummaryData = (
    overrides: Partial<TenantSummaryData> = {},
  ): TenantSummaryData => ({
    id: '123e4567-e89b-12d3-a456-426614174000',
    name: 'Acme Logistics',
    slug: 'acme-logistics',
    status: TenantStatus.ACTIVE,
    adminEmail: 'admin@acme.com',
    createdAt: sampleDate,
    updatedAt: sampleDate,
    subscription: {
      planCode: 'PRO',
      planName: 'Professional',
      status: 'ACTIVE',
      startDate: sampleDate,
      endDate: null,
    },
    quota: {
      ordersUsed: 150,
      ordersTotal: 10000,
      apiCallsUsed: 3200,
      apiCallsTotal: 100000,
    },
    ...overrides,
  });

  const createMockDetailData = (
    overrides: Partial<TenantDetailData> = {},
  ): TenantDetailData => ({
    ...createMockSummaryData(),
    phone: '0901234567',
    taxId: '0101234567',
    suspension: null,
    restoration: null,
    aggregates: {
      activeWarehouseCount: 2,
      currentMonthOrderCount: 45,
      connectedCarrierCount: 3,
    },
    ...overrides,
  });

  beforeEach(() => {
    mockRepository = {
      findPaginatedTenants: jest.fn(),
      findTenantDetailByIdOrSlug: jest.fn(),
      updateTenantStatus: jest.fn(),
    };

    mockNotificationPort = {
      notifyStatusChanged: jest.fn().mockResolvedValue(undefined),
    };

    service = new TenantManagementService(
      mockRepository as unknown as TenantManagementRepository,
      mockNotificationPort as unknown as TenantNotificationPort,
    );
  });

  describe('listTenants', () => {
    it('returns cursor-paginated data with mapped summaries including adminEmail and quota', async () => {
      const mockResult = {
        items: [createMockSummaryData()],
        hasNext: false,
        nextCursor: null,
      };
      mockRepository.findPaginatedTenants.mockResolvedValue(mockResult);

      const query: TenantListQueryDto = {
        limit: 10,
        sortBy: 'createdAt',
        sortOrder: 'desc',
      };
      const response = await service.listTenants(query);

      expect(mockRepository.findPaginatedTenants).toHaveBeenCalledWith(query);
      expect(response.items).toHaveLength(1);
      expect(response.items[0]).toMatchObject({
        id: '123e4567-e89b-12d3-a456-426614174000',
        adminEmail: 'admin@acme.com',
        quota: expect.objectContaining({
          ordersUsed: 150,
          ordersTotal: 10000,
        }),
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      expect(response.pagination).toEqual({
        limit: 10,
        hasNext: false,
        nextCursor: null,
      });
    });

    it('rejects with invalidDateRange if registeredTo is before registeredFrom', async () => {
      const registeredFrom = '2026-12-31T00:00:00.000Z';
      const registeredTo = '2026-01-01T00:00:00.000Z';
      const query: TenantListQueryDto = {
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        registeredFrom,
        registeredTo,
      };

      await expect(service.listTenants(query)).rejects.toThrow(
        invalidDateRange(registeredFrom, registeredTo),
      );
      expect(mockRepository.findPaginatedTenants).not.toHaveBeenCalled();
    });
  });

  describe('getTenantByIdOrSlug', () => {
    it('returns mapped detail dto without internal staff or raw settings array', async () => {
      const mockDetail = createMockDetailData({
        status: TenantStatus.SUSPENDED,
        suspension: {
          suspendedAt: '2026-02-01T00:00:00.000Z',
          suspendedBy: 'superadmin@smartchain.vn',
          reason: SuspensionReasonEnum.PAYMENT_DEFAULT,
          internalNote: 'Escalated note',
        },
      });
      mockRepository.findTenantDetailByIdOrSlug.mockResolvedValue(mockDetail);

      const response = await service.getTenantByIdOrSlug('acme-logistics');

      expect(mockRepository.findTenantDetailByIdOrSlug).toHaveBeenCalledWith(
        'acme-logistics',
      );
      expect(response.id).toBe(mockDetail.id);
      expect(response.phone).toBe('0901234567');
      expect(response.taxId).toBe('0101234567');
      expect(response.suspension?.reason).toBe(
        SuspensionReasonEnum.PAYMENT_DEFAULT,
      );
      expect(response.aggregates.activeWarehouseCount).toBe(2);
      expect(response.aggregates.connectedCarrierCount).toBe(3);

      // Verify privacy requirements: internal users and settings are not in response DTO
      expect(
        (response as unknown as Record<string, unknown>)['users'],
      ).toBeUndefined();
      expect(
        (response as unknown as Record<string, unknown>)['settings'],
      ).toBeUndefined();
    });

    it('throws tenantNotFound ApplicationError if repository returns null', async () => {
      mockRepository.findTenantDetailByIdOrSlug.mockResolvedValue(null);

      await expect(service.getTenantByIdOrSlug('non-existent')).rejects.toThrow(
        tenantNotFound('non-existent'),
      );
    });
  });

  describe('updateTenantStatus', () => {
    const context = {
      actorId: 'admin-1',
      actorEmail: 'admin@smartchain.vn',
      requestId: 'req-123',
      ip: '127.0.0.1',
    };

    it('rejects with validation error if restoration reason is shorter than 10 characters', async () => {
      const dto: UpdateTenantStatusDto = {
        status: TenantStatus.ACTIVE,
        reason: 'Too short',
      };

      await expect(
        service.updateTenantStatus('tenant-1', dto, context),
      ).rejects.toMatchObject({
        code: 'VALIDATION.INVALID_REASON',
        messageKey: 'validation.restorationReasonLength',
      });
      expect(mockRepository.updateTenantStatus).not.toHaveBeenCalled();
    });

    it('rejects with validation error if suspension reason is not an allowed enum', async () => {
      const dto: UpdateTenantStatusDto = {
        status: TenantStatus.SUSPENDED,
        reason: 'Not an allowed enum value',
      };

      await expect(
        service.updateTenantStatus('tenant-1', dto, context),
      ).rejects.toMatchObject({
        code: 'VALIDATION.INVALID_REASON',
        messageKey: 'validation.suspensionReasonInvalid',
      });
      expect(mockRepository.updateTenantStatus).not.toHaveBeenCalled();
    });

    it('updates status to SUSPENDED with valid enum, sends notification, and returns detail dto', async () => {
      const mockDetail = createMockDetailData({
        status: TenantStatus.SUSPENDED,
        adminEmail: 'admin@acme.com',
        suspension: {
          suspendedAt: '2026-03-01T00:00:00.000Z',
          suspendedBy: 'admin@smartchain.vn',
          reason: SuspensionReasonEnum.PAYMENT_DEFAULT,
          internalNote: 'Case #4902',
        },
      });
      mockRepository.updateTenantStatus.mockResolvedValue(mockDetail);

      const dto: UpdateTenantStatusDto = {
        status: TenantStatus.SUSPENDED,
        reason: SuspensionReasonEnum.PAYMENT_DEFAULT,
        internalNote: 'Case #4902',
      };

      const result = await service.updateTenantStatus(
        '123e4567-e89b-12d3-a456-426614174000',
        dto,
        context,
      );

      expect(mockRepository.updateTenantStatus).toHaveBeenCalledWith({
        id: '123e4567-e89b-12d3-a456-426614174000',
        status: TenantStatus.SUSPENDED,
        reason: SuspensionReasonEnum.PAYMENT_DEFAULT,
        internalNote: 'Case #4902',
        actor: {
          id: 'admin-1',
          email: 'admin@smartchain.vn',
        },
        context: {
          requestId: 'req-123',
          ip: '127.0.0.1',
        },
      });

      expect(mockNotificationPort.notifyStatusChanged).toHaveBeenCalledWith(
        expect.objectContaining({
          toEmail: 'admin@acme.com',
          status: TenantStatus.SUSPENDED,
          reason: SuspensionReasonEnum.PAYMENT_DEFAULT,
        }),
      );
      expect(result.status).toBe(TenantStatus.SUSPENDED);
    });

    it('updates status to ACTIVE with >= 10 chars restoration reason', async () => {
      const mockDetail = createMockDetailData({
        status: TenantStatus.ACTIVE,
        adminEmail: 'admin@acme.com',
        restoration: {
          unsuspendedAt: '2026-03-02T00:00:00.000Z',
          unsuspendedBy: 'admin@smartchain.vn',
          reason: 'Account reinstated after verification of payment receipt',
        },
      });
      mockRepository.updateTenantStatus.mockResolvedValue(mockDetail);

      const dto: UpdateTenantStatusDto = {
        status: TenantStatus.ACTIVE,
        reason: 'Account reinstated after verification of payment receipt',
      };

      const result = await service.updateTenantStatus(
        '123e4567-e89b-12d3-a456-426614174000',
        dto,
        context,
      );

      expect(result.status).toBe(TenantStatus.ACTIVE);
      expect(mockNotificationPort.notifyStatusChanged).toHaveBeenCalledWith(
        expect.objectContaining({
          toEmail: 'admin@acme.com',
          status: TenantStatus.ACTIVE,
        }),
      );
    });
  });
});
