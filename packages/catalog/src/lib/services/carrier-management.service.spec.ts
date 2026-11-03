import 'reflect-metadata';
import { Test, type TestingModule } from '@nestjs/testing';
import { ApplicationError } from '@orca/shared';

import { CarrierManagementRepository } from '../repositories/carrier-management.repository';
import { CarrierManagementService } from './carrier-management.service';

describe('CarrierManagementService', () => {
  let service: CarrierManagementService;
  let repository: jest.Mocked<CarrierManagementRepository>;

  beforeEach(async () => {
    const mockRepo: Partial<jest.Mocked<CarrierManagementRepository>> = {
      findPaginatedCarriers: jest.fn(),
      findCarrierById: jest.fn(),
      setCarrierHealth: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CarrierManagementService,
        {
          provide: CarrierManagementRepository,
          useValue: mockRepo,
        },
      ],
    }).compile();

    service = module.get<CarrierManagementService>(CarrierManagementService);
    repository = module.get(CarrierManagementRepository);
  });

  describe('listCarriers', () => {
    it('delegates query to repository', async () => {
      const mockResult = {
        items: [
          {
            id: 'c1',
            code: 'GHN',
            name: 'Giao Hàng Nhanh',
            logoUrl: null,
            isActive: true,
            endpointsCount: 2,
            servicesCount: 2,
            connectedTenantsCount: 5,
            monthlyPurchaseVolumeCount: 0,
            healthStatus: 'HEALTHY' as const,
            lastHealthCheckAt: null,
            latencyMs: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
        pagination: {
          limit: 20,
          hasNext: false,
          nextCursor: null,
        },
      };

      repository.findPaginatedCarriers.mockResolvedValue(mockResult);

      const query = { limit: 20 };
      const result = await service.listCarriers(query);

      expect(repository.findPaginatedCarriers).toHaveBeenCalledWith(query);
      expect(result).toEqual(mockResult);
    });
  });

  describe('getCarrierById', () => {
    it('returns carrier detail when found', async () => {
      const mockDetail = {
        id: 'c1',
        code: 'GHN',
        name: 'Giao Hàng Nhanh',
        logoUrl: 'https://example.com/logo.png',
        isActive: true,
        endpointsCount: 1,
        servicesCount: 1,
        connectedTenantsCount: 3,
        monthlyPurchaseVolumeCount: 0,
        healthStatus: 'HEALTHY' as const,
        lastHealthCheckAt: null,
        latencyMs: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        endpoints: [],
        services: [],
      };

      repository.findCarrierById.mockResolvedValue(mockDetail);

      const result = await service.getCarrierById('c1');

      expect(repository.findCarrierById).toHaveBeenCalledWith('c1');
      expect(result).toEqual(mockDetail);
    });

    it('throws ApplicationError NOT_FOUND when carrier is not found', async () => {
      repository.findCarrierById.mockResolvedValue(null);

      await expect(service.getCarrierById('non-existent')).rejects.toThrow(
        ApplicationError,
      );

      try {
        await service.getCarrierById('non-existent');
      } catch (err) {
        expect(err).toBeInstanceOf(ApplicationError);
        const appErr = err as ApplicationError;
        expect(appErr.category).toBe('NOT_FOUND');
        expect(appErr.code).toBe('CATALOG.CARRIER_NOT_FOUND');
        expect(appErr.messageKey).toBe('platform.carrierNotFound');
      }
    });
  });

  describe('setCarrierHealth', () => {
    it('delegates call to repository.setCarrierHealth', async () => {
      await service.setCarrierHealth('c1', {
        status: 'HEALTHY',
        latencyMs: 30,
      });

      expect(repository.setCarrierHealth).toHaveBeenCalledWith(
        'c1',
        { status: 'HEALTHY', latencyMs: 30 },
        undefined,
      );
    });
  });
});
