import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '@orca/db';
import Redis from 'ioredis';

import { CarrierHealthProbeService } from './carrier-health-probe.service';

jest.mock('ioredis');

describe('CarrierHealthProbeService', () => {
  let service: CarrierHealthProbeService;
  let mockRedisInstance: {
    connect: jest.Mock;
    set: jest.Mock;
    quit: jest.Mock;
    status: string;
  };

  const mockPrisma = {
    carrier: {
      findMany: jest.fn(),
    },
  };

  let config: Record<string, string>;

  beforeEach(async () => {
    jest.clearAllMocks();
    config = { REDIS_URL: 'redis://localhost:6379' };

    mockRedisInstance = {
      connect: jest.fn().mockResolvedValue('OK'),
      set: jest.fn().mockResolvedValue('OK'),
      quit: jest.fn().mockResolvedValue('OK'),
      status: 'ready',
    };

    (Redis as unknown as jest.Mock).mockImplementation(() => mockRedisInstance);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CarrierHealthProbeService,
        {
          provide: PrismaService,
          useValue: mockPrisma,
        },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => config[key] },
        },
      ],
    }).compile();

    service = module.get<CarrierHealthProbeService>(CarrierHealthProbeService);
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  it('should mark carrier as UNKNOWN if it has no active endpoints', async () => {
    mockPrisma.carrier.findMany.mockResolvedValue([
      {
        id: 'c1',
        code: 'GHN',
        name: 'Giao Hàng Nhanh',
        endpoints: [],
      },
    ]);

    await service.onModuleInit();
    await service.probeAllCarriers();

    expect(mockRedisInstance.set).toHaveBeenCalledWith(
      'carrier_health:c1',
      expect.stringContaining('"status":"UNKNOWN"'),
      'EX',
      86400,
    );
  });

  it('should probe endpoints and record HEALTHY when fetch succeeds', async () => {
    mockPrisma.carrier.findMany.mockResolvedValue([
      {
        id: 'c2',
        code: 'GHTK',
        name: 'Giao Hàng Tiết Kiệm',
        endpoints: [
          {
            id: 'e1',
            baseUrl: 'https://example.com/api',
            environment: 'PRODUCTION',
          },
        ],
      },
    ]);

    // Mock global.fetch
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      status: 200,
      ok: true,
    } as Response);

    try {
      await service.onModuleInit();
      await service.probeAllCarriers();

      expect(mockRedisInstance.set).toHaveBeenCalledWith(
        'carrier_health:c2',
        expect.stringContaining('"status":"HEALTHY"'),
        'EX',
        86400,
      );
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('should record DOWN when endpoint fetch fails', async () => {
    mockPrisma.carrier.findMany.mockResolvedValue([
      {
        id: 'c3',
        code: 'VTP',
        name: 'Viettel Post',
        endpoints: [
          {
            id: 'e2',
            baseUrl: 'https://invalid-carrier.example.com',
            environment: 'PRODUCTION',
          },
        ],
      },
    ]);

    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockRejectedValue(new Error('Network error'));

    try {
      await service.onModuleInit();
      await service.probeAllCarriers();

      expect(mockRedisInstance.set).toHaveBeenCalledWith(
        'carrier_health:c3',
        expect.stringContaining('"status":"DOWN"'),
        'EX',
        86400,
      );
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('probes the simulator instead of real endpoints when DISPATCH_CARRIER_TRANSPORT=MOCK3PL', async () => {
    config['DISPATCH_CARRIER_TRANSPORT'] = 'MOCK3PL';
    config['DISPATCH_MOCK3PL_URL'] = 'http://127.0.0.1:3100/mock3pl';
    mockPrisma.carrier.findMany.mockResolvedValue([
      {
        id: 'c4',
        code: 'GHN',
        name: 'Giao Hàng Nhanh',
        endpoints: [
          {
            id: 'e1',
            baseUrl: 'https://dev-online-gateway.ghn.vn/shiip/public-api',
            environment: 'SANDBOX',
          },
        ],
      },
      { id: 'c5', code: 'JT_EXPRESS', name: 'J&T', endpoints: [] },
    ]);
    const originalFetch = global.fetch;
    const fetchMock = jest
      .fn()
      .mockResolvedValue({ status: 404, ok: false } as Response);
    global.fetch = fetchMock;

    try {
      await service.onModuleInit();
      await service.probeAllCarriers();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        'http://127.0.0.1:3100/mock3pl',
        expect.anything(),
      );
      expect(mockRedisInstance.set).toHaveBeenCalledWith(
        'carrier_health:c4',
        expect.stringContaining('"status":"HEALTHY"'),
        'EX',
        86400,
      );
      expect(mockRedisInstance.set).toHaveBeenCalledWith(
        'carrier_health:c5',
        expect.stringContaining('"status":"UNKNOWN"'),
        'EX',
        86400,
      );
    } finally {
      global.fetch = originalFetch;
    }
  });
});
