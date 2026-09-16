import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TenantStatus } from '@prisma/client';
import { PrismaService } from '@smartchain/db';
import type Redis from 'ioredis';

import { PlatformDashboardService } from './platform-dashboard.service';

describe('PlatformDashboardService', () => {
  let service: PlatformDashboardService;
  let mockRedis: {
    ping: jest.Mock;
    quit: jest.Mock;
  };

  const mockTx = {
    user: {
      count: jest.fn(),
    },
    tenantCarrierCredential: {
      groupBy: jest.fn(),
    },
    dispatchAttempt: {
      count: jest.fn(),
    },
    jobExecution: {
      count: jest.fn(),
      groupBy: jest.fn(),
    },
  };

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
    $queryRaw: jest.fn(),
    withPlatformAdmin: jest.fn(
      async (callback: (tx: typeof mockTx) => Promise<unknown>) => {
        return callback(mockTx);
      },
    ),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    mockRedis = {
      ping: jest.fn().mockResolvedValue('PONG'),
      quit: jest.fn().mockResolvedValue('OK'),
    };

    const mockConfig = {
      get: jest.fn().mockReturnValue('redis://localhost:6379'),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        PlatformDashboardService,
        {
          provide: PrismaService,
          useValue: mockPrisma,
        },
        {
          provide: ConfigService,
          useValue: mockConfig,
        },
      ],
    }).compile();

    service = moduleRef.get(PlatformDashboardService);

    // Replace internal redis with mock
    Object.defineProperty(service, 'redis', {
      value: mockRedis as unknown as Redis,
      writable: true,
    });
  });

  it('aggregates system dashboard overview metrics correctly when all services are healthy', async () => {
    mockPrisma.tenant.count
      .mockResolvedValueOnce(50) // total
      .mockResolvedValueOnce(45) // active
      .mockResolvedValueOnce(3) // suspended
      .mockResolvedValueOnce(5) // newLast7Days
      .mockResolvedValueOnce(12); // newLast30Days

    mockTx.user.count.mockResolvedValue(120);

    mockPrisma.carrier.count
      .mockResolvedValueOnce(3) // totalCarriers
      .mockResolvedValueOnce(3); // activeCarriers
    mockPrisma.carrierEndpoint.count.mockResolvedValue(6);
    mockPrisma.carrierService.count.mockResolvedValue(6);

    // Distinct connected tenants via groupBy
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([
      { tenantId: 't1' },
      { tenantId: 't2' },
    ]);

    // Dispatch attempts for error rate
    mockTx.dispatchAttempt.count
      .mockResolvedValueOnce(100) // total
      .mockResolvedValueOnce(2); // failed

    // Health probe: DB & Queue
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mockTx.jobExecution.count.mockImplementation(async (args: any) => {
      if (args?.where?.status === 'DLQ') {
        return 0;
      }
      if (args?.where?.status === 'RUNNING') {
        return 2;
      }
      if (args?.where?.finishedAt) {
        return 30;
      }
      return 0;
    });

    mockTx.jobExecution.groupBy.mockResolvedValue([
      { tenantId: '00000000-0000-4000-8000-000000000001', _count: { id: 25 } },
    ]);

    const sampleDate = new Date('2026-09-01T00:00:00.000Z');
    mockPrisma.tenant.findMany.mockImplementation(async (args: any) => {
      if (args?.select?.slug) {
        return [
          {
            id: '00000000-0000-4000-8000-000000000001',
            name: 'Acme Corp',
            slug: 'acme-corp',
            status: TenantStatus.ACTIVE,
            createdAt: sampleDate,
          },
        ];
      }
      return [
        {
          id: '00000000-0000-4000-8000-000000000001',
          name: 'Acme Corp',
        },
      ];
    });

    const result = await service.getSystemOverview();

    expect(result.tenants.total).toBe(50);
    expect(result.tenants.active).toBe(45);
    expect(result.users.totalUsers).toBe(120);
    expect(result.users.status).toBe('AVAILABLE');

    expect(result.carriers.totalCarriers).toBe(3);
    expect(result.carriers.totalConnectedTenants).toBe(2);
    expect(result.carriers.status).toBe('AVAILABLE');
    expect(result.carriers.errorRatePercentage).toBe(2);

    expect(result.health.overallStatus).toBe('HEALTHY');
    expect(result.health.database.status).toBe('UP');
    expect(result.health.redis.status).toBe('UP');
    expect(result.health.queue.status).toBe('UP');
    expect(result.health.queue.dlqCount).toBe(0);
    expect(result.health.queue.activeWorkersCount).toBe(2);
    expect(result.health.warnings).toEqual([]);

    expect(result.volume.dlqBacklog).toBe(0);
    expect(result.volume.throughputPerMinute).toBe(2);
    expect(result.volume.topTenants).toHaveLength(1);
    expect(result.volume.topTenants[0]?.tenantName).toBe('Acme Corp');
    expect(result.volume.topTenants[0]?.orderVolume).toBe(25);
  });

  it('degrades health and includes warnings when Dead Letter Queue has jobs', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockTx.user.count.mockResolvedValue(10);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.count.mockResolvedValue(0);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);

    // DLQ count is 5
    mockTx.jobExecution.count.mockImplementation(async (args: any) => {
      if (args?.where?.status === 'DLQ') {
        return 5;
      }
      if (args?.where?.status === 'RUNNING') {
        return 1;
      }
      return 0;
    });
    mockTx.jobExecution.groupBy.mockResolvedValue([]);

    const result = await service.getSystemOverview();

    expect(result.health.overallStatus).toBe('DEGRADED');
    expect(result.health.queue.status).toBe('DEGRADED');
    expect(result.health.queue.dlqCount).toBe(5);
    expect(result.health.warnings).toContain(
      'Queue has 5 jobs in Dead Letter Queue',
    );
    expect(result.volume.dlqBacklog).toBe(5);
  });

  it('reports Redis as DOWN, queue as DOWN, and overallStatus as UNHEALTHY when Redis probe fails', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockTx.user.count.mockResolvedValue(0);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.count.mockResolvedValue(0);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mockTx.jobExecution.count.mockResolvedValue(0);
    mockTx.jobExecution.groupBy.mockResolvedValue([]);

    mockRedis.ping.mockRejectedValue(new Error('Redis connection refused'));

    const result = await service.getSystemOverview();

    expect(result.health.overallStatus).toBe('UNHEALTHY');
    expect(result.health.redis.status).toBe('DOWN');
    expect(result.health.queue.status).toBe('DOWN');
    expect(result.health.warnings).toContain('Redis service is unreachable');
  });

  it('reports database as DOWN and overallStatus as UNHEALTHY when DB ping fails', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockTx.user.count.mockResolvedValue(0);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.count.mockResolvedValue(0);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    mockTx.jobExecution.count.mockResolvedValue(0);
    mockTx.jobExecution.groupBy.mockResolvedValue([]);

    mockPrisma.$queryRaw.mockRejectedValue(new Error('Connection lost'));

    const result = await service.getSystemOverview();

    expect(result.health.overallStatus).toBe('UNHEALTHY');
    expect(result.health.database.status).toBe('DOWN');
    expect(result.health.warnings).toContain('Database service is down');
  });

  it('handles user count query failure cleanly with null and UNAVAILABLE status without returning fake 0 (P2 fix)', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.count.mockResolvedValue(0);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mockTx.jobExecution.count.mockResolvedValue(0);
    mockTx.jobExecution.groupBy.mockResolvedValue([]);

    // User count query fails
    mockTx.user.count.mockRejectedValue(new Error('RLS or timeout error'));

    const result = await service.getSystemOverview();

    expect(result.users.totalUsers).toBeNull();
    expect(result.users.status).toBe('UNAVAILABLE');
    expect(result.health.overallStatus).toBe('DEGRADED');
    expect(result.health.warnings).toContain(
      'User account metrics are currently unavailable',
    );
  });

  it('handles carrier credential query failure cleanly with null and UNAVAILABLE status (P2 fix)', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockTx.user.count.mockResolvedValue(10);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockTx.dispatchAttempt.count.mockResolvedValue(0);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mockTx.jobExecution.count.mockResolvedValue(0);
    mockTx.jobExecution.groupBy.mockResolvedValue([]);

    // Credential query fails
    mockTx.tenantCarrierCredential.groupBy.mockRejectedValue(
      new Error('DB pool exhausted'),
    );

    const result = await service.getSystemOverview();

    expect(result.carriers.totalConnectedTenants).toBeNull();
    expect(result.carriers.status).toBe('UNAVAILABLE');
    expect(result.health.overallStatus).toBe('DEGRADED');
    expect(result.health.warnings).toContain(
      'Carrier connection metrics are currently unavailable',
    );
  });
});
