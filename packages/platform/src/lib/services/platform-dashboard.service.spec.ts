import { Test } from '@nestjs/testing';
import { TenantStatus } from '@prisma/client';
import { PrismaService } from '@smartchain/db';

import { PlatformDashboardService } from './platform-dashboard.service';

describe('PlatformDashboardService', () => {
  let service: PlatformDashboardService;

  const mockPrisma = {
    tenant: {
      count: jest.fn(),
      findMany: jest.fn(),
    },
    carrier: {
      count: jest.fn(),
    },
    carrierEndpoint: {
      count: jest.fn(),
    },
    carrierService: {
      count: jest.fn(),
    },
    tenantCarrierCredential: {
      count: jest.fn(),
    },
    user: {
      count: jest.fn(),
    },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const moduleRef = await Test.createTestingModule({
      providers: [
        PlatformDashboardService,
        {
          provide: PrismaService,
          useValue: mockPrisma,
        },
      ],
    }).compile();

    service = moduleRef.get(PlatformDashboardService);
  });

  it('aggregates system dashboard overview metrics correctly when database is healthy', async () => {
    mockPrisma.tenant.count
      .mockResolvedValueOnce(50) // total
      .mockResolvedValueOnce(45) // active
      .mockResolvedValueOnce(3) // suspended
      .mockResolvedValueOnce(5) // newLast7Days
      .mockResolvedValueOnce(12); // newLast30Days

    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          $queryRaw: jest.fn().mockResolvedValue([]),
          user: { count: jest.fn().mockResolvedValue(120) },
        };
        return callback(tx);
      },
    );

    mockPrisma.carrier.count
      .mockResolvedValueOnce(3) // totalCarriers
      .mockResolvedValueOnce(3); // activeCarriers
    mockPrisma.carrierEndpoint.count.mockResolvedValue(6);
    mockPrisma.carrierService.count.mockResolvedValue(6);
    mockPrisma.tenantCarrierCredential.count.mockResolvedValue(20);

    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);

    const sampleDate = new Date('2026-09-01T00:00:00.000Z');
    mockPrisma.tenant.findMany.mockResolvedValue([
      {
        id: '00000000-0000-4000-8000-000000000001',
        name: 'Acme Corp',
        slug: 'acme-corp',
        status: TenantStatus.ACTIVE,
        createdAt: sampleDate,
      },
    ]);

    const result = await service.getSystemOverview();

    expect(result.tenants.total).toBe(50);
    expect(result.tenants.active).toBe(45);
    expect(result.tenants.suspended).toBe(3);
    expect(result.tenants.newLast7Days).toBe(5);
    expect(result.users.totalUsers).toBe(120);
    expect(result.carriers.totalCarriers).toBe(3);
    expect(result.carriers.activeCarriers).toBe(3);
    expect(result.carriers.activeEndpointsCount).toBe(6);
    expect(result.carriers.activeServicesCount).toBe(6);
    expect(result.carriers.totalConnectedTenants).toBe(20);
    expect(result.health.overallStatus).toBe('HEALTHY');
    expect(result.health.database.status).toBe('UP');
    expect(result.recentTenants).toHaveLength(1);
    expect(result.recentTenants[0]?.slug).toBe('acme-corp');
  });

  it('reports database as DOWN and overallStatus as UNHEALTHY when ping fails', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockPrisma.$transaction.mockResolvedValue(0);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockPrisma.tenantCarrierCredential.count.mockResolvedValue(0);
    mockPrisma.tenant.findMany.mockResolvedValue([]);

    mockPrisma.$queryRaw.mockRejectedValue(new Error('Connection lost'));

    const result = await service.getSystemOverview();

    expect(result.health.overallStatus).toBe('UNHEALTHY');
    expect(result.health.database.status).toBe('DOWN');
  });

  it('falls back to 0 users if platform admin query fails', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockPrisma.$transaction.mockRejectedValue(new Error('RLS violation'));
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockPrisma.tenantCarrierCredential.count.mockResolvedValue(0);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);

    const result = await service.getSystemOverview();

    expect(result.users.totalUsers).toBe(0);
  });
});
