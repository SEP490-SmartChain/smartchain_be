import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import { PrismaService } from '@smartchain/db';

import { CarrierManagementRepository } from './carrier-management.repository';

describe('CarrierManagementRepository (Unit)', () => {
  let repository: CarrierManagementRepository;
  let mockPrisma: any;
  let mockConfig: any;

  beforeEach(() => {
    mockPrisma = {
      carrier: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
      },
      tenantCarrierCredential: {
        groupBy: jest.fn(),
      },
      withPlatformAdmin: jest.fn(async (cb: (tx: any) => Promise<any>) => {
        return cb(mockPrisma);
      }),
    };

    mockConfig = {
      get: jest.fn().mockReturnValue(undefined),
    };

    repository = new CarrierManagementRepository(
      mockPrisma as unknown as PrismaService,
      mockConfig as unknown as ConfigService,
    );
  });

  describe('findPaginatedCarriers', () => {
    it('orders by isActive desc, name asc, id asc', async () => {
      mockPrisma.carrier.findMany.mockResolvedValue([]);

      await repository.findPaginatedCarriers({ limit: 10 });

      expect(mockPrisma.carrier.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'asc' }],
          take: 11,
        }),
      );
    });

    it('queries distinct connected tenants using withPlatformAdmin', async () => {
      const carrier1 = {
        id: 'carrier-1',
        code: 'GHN',
        name: 'Giao Hàng Nhanh',
        logoUrl: null,
        isActive: true,
        _count: { endpoints: 2, services: 3 },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      };
      const carrier2 = {
        id: 'carrier-2',
        code: 'VTP',
        name: 'Viettel Post',
        logoUrl: null,
        isActive: true,
        _count: { endpoints: 1, services: 1 },
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      };

      mockPrisma.carrier.findMany.mockResolvedValue([carrier1, carrier2]);
      mockPrisma.tenantCarrierCredential.groupBy.mockResolvedValue([
        { carrierId: 'carrier-1', tenantId: 'tenant-a' },
        { carrierId: 'carrier-1', tenantId: 'tenant-b' },
        { carrierId: 'carrier-2', tenantId: 'tenant-a' },
      ]);

      const result = await repository.findPaginatedCarriers({ limit: 10 });

      expect(mockPrisma.withPlatformAdmin).toHaveBeenCalled();
      expect(mockPrisma.tenantCarrierCredential.groupBy).toHaveBeenCalledWith({
        by: ['carrierId', 'tenantId'],
        where: {
          carrierId: { in: ['carrier-1', 'carrier-2'] },
          status: 'CONNECTED',
          deletedAt: null,
        },
      });

      expect(result.items).toHaveLength(2);
      expect(result.items[0]?.connectedTenantsCount).toBe(2);
      expect(result.items[1]?.connectedTenantsCount).toBe(1);
      expect(result.items[0]?.healthStatus).toBe('UNKNOWN');
      expect(result.items[0]?.lastHealthCheckAt).toBeNull();
      expect(result.items[0]?.latencyMs).toBeNull();
    });
  });

  describe('findCarrierById', () => {
    it('queries connected tenants count via withPlatformAdmin and returns details', async () => {
      const carrier = {
        id: 'carrier-1',
        code: 'GHN',
        name: 'Giao Hàng Nhanh',
        logoUrl: null,
        isActive: true,
        _count: { endpoints: 1, services: 1 },
        endpoints: [],
        services: [],
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      };

      mockPrisma.carrier.findFirst.mockResolvedValue(carrier);
      mockPrisma.tenantCarrierCredential.groupBy.mockResolvedValue([
        { tenantId: 'tenant-a' },
        { tenantId: 'tenant-b' },
      ]);

      const result = await repository.findCarrierById('carrier-1');

      expect(result).not.toBeNull();
      expect(result?.connectedTenantsCount).toBe(2);
      expect(result?.healthStatus).toBe('UNKNOWN');
      expect(mockPrisma.withPlatformAdmin).toHaveBeenCalled();
    });

    it('returns null when carrier does not exist', async () => {
      mockPrisma.carrier.findFirst.mockResolvedValue(null);

      const result = await repository.findCarrierById('carrier-nonexistent');

      expect(result).toBeNull();
    });
  });
});
