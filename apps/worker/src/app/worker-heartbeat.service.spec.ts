import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import Redis from 'ioredis';

import { WorkerHeartbeatService } from './worker-heartbeat.service';

jest.mock('ioredis');

describe('WorkerHeartbeatService', () => {
  let service: WorkerHeartbeatService;
  let mockRedisInstance: {
    connect: jest.Mock;
    set: jest.Mock;
    del: jest.Mock;
    quit: jest.Mock;
    status: string;
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    mockRedisInstance = {
      connect: jest.fn().mockResolvedValue('OK'),
      set: jest.fn().mockResolvedValue('OK'),
      del: jest.fn().mockResolvedValue(1),
      quit: jest.fn().mockResolvedValue('OK'),
      status: 'ready',
    };

    (Redis as unknown as jest.Mock).mockImplementation(() => mockRedisInstance);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WorkerHeartbeatService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue('redis://localhost:6379'),
          },
        },
      ],
    }).compile();

    service = module.get<WorkerHeartbeatService>(WorkerHeartbeatService);
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  it('should initialize and schedule heartbeat even if initial connect fails', async () => {
    mockRedisInstance.connect.mockRejectedValueOnce(
      new Error('Connection failed'),
    );

    await service.onModuleInit();

    expect(Redis).toHaveBeenCalledWith(
      'redis://localhost:6379',
      expect.any(Object),
    );
    expect(mockRedisInstance.connect).toHaveBeenCalled();
    // service should not crash, and teardown should be clean
  });

  it('should emit heartbeat when Redis is ready', async () => {
    await service.onModuleInit();

    expect(mockRedisInstance.set).toHaveBeenCalledWith(
      expect.stringContaining('worker:heartbeat:'),
      expect.stringContaining('"pid":'),
      'EX',
      30,
    );
  });

  it('should clean up heartbeat key and quit Redis on module destroy', async () => {
    await service.onModuleInit();
    await service.onModuleDestroy();

    expect(mockRedisInstance.del).toHaveBeenCalled();
    expect(mockRedisInstance.quit).toHaveBeenCalled();
  });
});
