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
    scan: jest.Mock;
    zcard: jest.Mock;
    llen: jest.Mock;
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
      groupBy: jest.fn(),
    },
    dispatchDecision: {
      count: jest.fn(),
    },
    jobExecution: {
      count: jest.fn(),
      groupBy: jest.fn(),
    },
    order: {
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
      findMany: jest.fn(),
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
      scan: jest
        .fn()
        .mockImplementation(
          (_cursor: string, _match: string, pattern: string) => {
            if (pattern.includes('worker:heartbeat')) {
              return Promise.resolve(['0', ['worker:heartbeat:w1']]);
            }
            if (pattern.includes('bull:*:meta')) {
              return Promise.resolve(['0', []]);
            }
            return Promise.resolve(['0', []]);
          },
        ),
      zcard: jest.fn().mockResolvedValue(0),
      llen: jest.fn().mockResolvedValue(0),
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

  it('aggregates system dashboard overview metrics correctly when all services are healthy and worker heartbeats exist', async () => {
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

    const activeCarriers = [
      { id: 'c1', code: 'GHN', name: 'Giao Hàng Nhanh' },
      { id: 'c2', code: 'VTP', name: 'Viettel Post' },
    ];
    mockPrisma.carrier.findMany.mockResolvedValue(activeCarriers);

    // Distinct connected tenants via groupBy
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([
      { tenantId: 't1' },
      { tenantId: 't2' },
    ]);

    // Dispatch attempts grouped by carrier
    mockTx.dispatchAttempt.groupBy
      .mockResolvedValueOnce([
        { carrierId: 'c1', _count: { id: 80 } },
        { carrierId: 'c2', _count: { id: 20 } },
      ]) // totalByCarrier
      .mockResolvedValueOnce([{ carrierId: 'c1', _count: { id: 2 } }]); // failedByCarrier

    // Health probe: DB
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);

    // BullMQ counts (DLQ = 0, active = 1 across queues)
    mockRedis.zcard.mockResolvedValue(0);
    mockRedis.llen.mockResolvedValue(1);

    // System Volume: orders & dispatchDecisions (throughputPerHour)
    mockTx.order.count.mockResolvedValueOnce(1420); // dailyOrderVolume (24h)
    mockTx.dispatchDecision.count.mockResolvedValueOnce(120); // throughputPerHour (1h)

    mockTx.order.groupBy.mockResolvedValue([
      { tenantId: '00000000-0000-4000-8000-000000000001', _count: { id: 25 } },
    ]);

    const sampleDate = new Date('2026-09-01T00:00:00.000Z');
    mockPrisma.tenant.findMany.mockImplementation(async (args: any) => {
      if (args?.select?.slug && !args?.select?.subscriptions) {
        // recentTenants query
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
      // topTenants query with subscriptions and usageCounters
      return [
        {
          id: '00000000-0000-4000-8000-000000000001',
          name: 'Acme Corp',
          slug: 'acme-corp',
          status: TenantStatus.ACTIVE,
          subscriptions: [
            {
              plan: {
                orderQuota: 1000,
              },
            },
          ],
          usageCounters: [
            {
              orderCount: 650,
            },
          ],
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
    expect(result.carriers.carrierErrorRates).toHaveLength(2);
    expect(result.carriers.carrierErrorRates[0]).toEqual({
      carrierId: 'c1',
      carrierCode: 'GHN',
      carrierName: 'Giao Hàng Nhanh',
      totalAttempts: 80,
      failedAttempts: 2,
      errorRatePercentage: 2.5,
    });
    expect(result.carriers.carrierErrorRates[1]).toEqual({
      carrierId: 'c2',
      carrierCode: 'VTP',
      carrierName: 'Viettel Post',
      totalAttempts: 20,
      failedAttempts: 0,
      errorRatePercentage: 0,
    });

    expect(result.health.overallStatus).toBe('HEALTHY');
    expect(result.health.database.status).toBe('UP');
    expect(result.health.redis.status).toBe('UP');
    expect(result.health.queue.status).toBe('UP');
    expect(result.health.queue.dlqCount).toBe(0);
    expect(result.health.queue.activeWorkersCount).toBe(1);
    expect(result.health.queue.activeJobsCount).toBeGreaterThanOrEqual(1);
    // SRS p.78: sla30DayAvailabilityPercentage is null when genuine infrastructure telemetry is not recorded
    expect(result.health.sla30DayAvailabilityPercentage).toBeNull();
    expect(result.health.warnings).toEqual([]);

    expect(result.volume.status).toBe('AVAILABLE');
    expect(result.volume.dlqBacklog).toBe(0);
    expect(result.volume.dailyOrderVolume).toBe(1420);
    expect(result.volume.throughputPerHour).toBe(120);
    expect(result.volume.throughputPerMinute).toBe(2);
    expect(result.volume.topTenants).toHaveLength(1);
    expect(result.volume.topTenants[0]).toEqual({
      tenantId: '00000000-0000-4000-8000-000000000001',
      tenantName: 'Acme Corp',
      tenantCode: 'acme-corp',
      status: TenantStatus.ACTIVE,
      orderVolume: 25,
      quotaConsumedPercentage: 65,
    });
  });

  it('marks queue as DOWN and overallStatus as UNHEALTHY when no workers are active (P1 fix: worker outage)', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockTx.user.count.mockResolvedValue(0);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockPrisma.carrier.findMany.mockResolvedValue([]);
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.count.mockResolvedValue(0);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mockTx.order.count.mockResolvedValue(0);
    mockTx.dispatchDecision.count.mockResolvedValue(0);
    mockTx.order.groupBy.mockResolvedValue([]);

    // Worker keys in Redis is EMPTY -> 0 workers running
    mockRedis.scan.mockResolvedValue(['0', []]);

    const result = await service.getSystemOverview();

    expect(result.health.queue.activeWorkersCount).toBe(0);
    expect(result.health.queue.status).toBe('DOWN');
    expect(result.health.overallStatus).toBe('UNHEALTHY');
    expect(result.health.warnings).toContain(
      'No active background workers detected',
    );
  });

  it('returns null for sla30DayAvailabilityPercentage during database or redis outage (P1 fix: no fake 99.95)', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockTx.user.count.mockResolvedValue(0);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockPrisma.carrier.findMany.mockResolvedValue([]);
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.groupBy.mockResolvedValue([]);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    mockTx.order.count.mockResolvedValue(0);
    mockTx.dispatchDecision.count.mockResolvedValue(0);
    mockTx.order.groupBy.mockResolvedValue([]);

    // Redis probe fails
    mockRedis.ping.mockRejectedValue(new Error('Redis connection refused'));

    const result = await service.getSystemOverview();

    expect(result.health.redis.status).toBe('DOWN');
    expect(result.health.overallStatus).toBe('UNHEALTHY');
    expect(result.health.sla30DayAvailabilityPercentage).toBeNull();
  });

  it('degrades health and includes warnings when Dead Letter Queue has jobs', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockTx.user.count.mockResolvedValue(10);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockPrisma.carrier.findMany.mockResolvedValue([]);
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.count.mockResolvedValue(0);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mockTx.order.count.mockResolvedValue(0);
    mockTx.dispatchDecision.count.mockResolvedValue(0);
    mockTx.order.groupBy.mockResolvedValue([]);

    // BullMQ failed jobs count is 5
    mockRedis.zcard.mockImplementation(async (key: string) => {
      if (key === 'bull:email-verification:failed') {
        return 5;
      }
      return 0;
    });

    const result = await service.getSystemOverview();

    expect(result.health.overallStatus).toBe('DEGRADED');
    expect(result.health.queue.status).toBe('DEGRADED');
    expect(result.health.queue.dlqCount).toBe(5);
    expect(result.health.warnings).toContain(
      'Queue has 5 jobs in Dead Letter Queue',
    );
    expect(result.volume.dlqBacklog).toBe(5);
  });

  it('triggers warning and degrades health when a top tenant exceeds 80% quota (P2 fix: SRS p.77)', async () => {
    mockPrisma.tenant.count.mockResolvedValue(1);
    mockTx.user.count.mockResolvedValue(5);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockPrisma.carrier.findMany.mockResolvedValue([]);
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.groupBy.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mockTx.order.count.mockResolvedValue(100);
    mockTx.dispatchDecision.count.mockResolvedValue(50);
    mockTx.order.groupBy.mockResolvedValue([
      { tenantId: 't-high-quota', _count: { id: 85 } },
    ]);

    mockPrisma.tenant.findMany.mockImplementation(async (args: any) => {
      if (args?.select?.subscriptions) {
        return [
          {
            id: 't-high-quota',
            name: 'Overloaded Tenant',
            slug: 'overloaded-tenant',
            status: TenantStatus.ACTIVE,
            subscriptions: [
              {
                plan: {
                  orderQuota: 1000,
                },
              },
            ],
            usageCounters: [
              {
                orderCount: 850, // 85% > 80% threshold
              },
            ],
          },
        ];
      }
      return [];
    });

    const result = await service.getSystemOverview();

    expect(result.volume.topTenants[0]?.quotaConsumedPercentage).toBe(85);
    expect(result.health.overallStatus).toBe('DEGRADED');
    expect(result.health.warnings).toContain(
      'Tenant "Overloaded Tenant" (overloaded-tenant) has consumed 85% of order quota (>80%)',
    );
  });

  it('handles system volume query failure with UNAVAILABLE status, null values, and degrades health (P2 fix: failure not zero)', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockTx.user.count.mockResolvedValue(10);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockPrisma.carrier.findMany.mockResolvedValue([]);
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.groupBy.mockResolvedValue([]);
    mockTx.dispatchAttempt.count.mockResolvedValue(0);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);

    // Orders query fails with error
    mockTx.order.count.mockRejectedValue(new Error('Database timeout'));

    const result = await service.getSystemOverview();

    expect(result.volume.status).toBe('UNAVAILABLE');
    expect(result.volume.dlqBacklog).toBeNull();
    expect(result.volume.dailyOrderVolume).toBeNull();
    expect(result.volume.throughputPerHour).toBeNull();
    expect(result.volume.throughputPerMinute).toBeNull();
    expect(result.volume.topTenants).toEqual([]);
    expect(result.health.overallStatus).toBe('DEGRADED');
    expect(result.health.warnings).toContain(
      'Order volume and throughput telemetry metrics are currently unavailable',
    );
  });

  it('handles carrier error rate query failure with UNAVAILABLE status, null error rate, and degrades health', async () => {
    mockPrisma.tenant.count.mockResolvedValue(0);
    mockTx.user.count.mockResolvedValue(10);
    mockPrisma.carrier.count.mockResolvedValue(0);
    mockPrisma.carrierEndpoint.count.mockResolvedValue(0);
    mockPrisma.carrierService.count.mockResolvedValue(0);
    mockPrisma.carrier.findMany.mockResolvedValue([]);
    mockTx.tenantCarrierCredential.groupBy.mockResolvedValue([]);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mockTx.order.count.mockResolvedValue(0);
    mockTx.dispatchDecision.count.mockResolvedValue(0);
    mockTx.order.groupBy.mockResolvedValue([]);

    // Dispatch attempt query fails
    mockTx.dispatchAttempt.groupBy.mockRejectedValue(
      new Error('Dispatch table error'),
    );

    const result = await service.getSystemOverview();

    expect(result.carriers.status).toBe('UNAVAILABLE');
    expect(result.carriers.errorRatePercentage).toBeNull();
    expect(result.carriers.carrierErrorRates).toEqual([]);
    expect(result.health.overallStatus).toBe('DEGRADED');
    expect(result.health.warnings).toContain(
      'Carrier connection and error rate metrics are currently unavailable',
    );
  });
});
