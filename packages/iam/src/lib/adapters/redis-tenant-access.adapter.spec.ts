import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';

import { RedisTenantAccessAdapter } from './redis-tenant-access.adapter';

describe('RedisTenantAccessAdapter', () => {
  let adapter: RedisTenantAccessAdapter;
  let mockRedis: {
    pipeline: jest.Mock;
    scan: jest.Mock;
    unlink: jest.Mock;
    get: jest.Mock;
    mget: jest.Mock;
    quit: jest.Mock;
  };
  let mockPipeline: {
    set: jest.Mock;
    del: jest.Mock;
    exec: jest.Mock;
  };

  const tenantId = '00000000-0000-4000-8000-000000000001';

  beforeEach(() => {
    mockPipeline = {
      set: jest.fn().mockReturnThis(),
      del: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };

    mockRedis = {
      pipeline: jest.fn().mockReturnValue(mockPipeline),
      scan: jest.fn().mockResolvedValue(['0', []]),
      unlink: jest.fn().mockResolvedValue(0),
      get: jest.fn().mockResolvedValue(null),
      mget: jest.fn().mockResolvedValue([]),
      quit: jest.fn().mockResolvedValue('OK'),
    };

    const configService = {
      get: jest.fn().mockReturnValue('redis://localhost:6379'),
    } as unknown as ConfigService;

    adapter = new RedisTenantAccessAdapter(configService);
    // Replace client with mock
    Object.defineProperty(adapter, 'redis', {
      value: mockRedis as unknown as Redis,
      writable: true,
    });
  });

  describe('blockTenantIngest', () => {
    it('invalidates cache before setting suspension and blacklist flags (regression: flags are never deleted by scan/unlink)', async () => {
      const executionOrder: string[] = [];

      mockRedis.scan.mockImplementation(async (_cursor, _match, pattern) => {
        executionOrder.push(`scan:${pattern}`);
        if (pattern === `tenant:${tenantId}:*`) {
          return [
            '0',
            [`tenant:${tenantId}:cached_orders`, `tenant:${tenantId}:config`],
          ];
        }
        return ['0', []];
      });

      mockRedis.unlink.mockImplementation(async (...keys) => {
        executionOrder.push(`unlink:${keys.join(',')}`);
        return keys.length;
      });

      mockPipeline.exec.mockImplementation(async () => {
        executionOrder.push('pipeline.exec');
        return [];
      });

      await adapter.blockTenantIngest(tenantId);

      // Verify execution order: scan & unlink happen BEFORE pipeline.exec sets the flags
      const scanIndex = executionOrder.findIndex((op) =>
        op.startsWith('scan:'),
      );
      const unlinkIndex = executionOrder.findIndex((op) =>
        op.startsWith('unlink:'),
      );
      const pipelineIndex = executionOrder.indexOf('pipeline.exec');

      expect(scanIndex).toBeGreaterThanOrEqual(0);
      expect(unlinkIndex).toBeGreaterThan(scanIndex);
      expect(pipelineIndex).toBeGreaterThan(unlinkIndex);

      // Verify the flags were set in pipeline
      expect(mockPipeline.set).toHaveBeenCalledWith(
        `tenant:${tenantId}:status`,
        'SUSPENDED',
      );
      expect(mockPipeline.set).toHaveBeenCalledWith(
        `auth:blacklist:tenant:${tenantId}`,
        '1',
        'EX',
        expect.any(Number),
      );

      // Verify the unlinked keys did not include the status or blacklist flags
      for (const call of mockRedis.unlink.mock.calls) {
        expect(call).not.toContain(`tenant:${tenantId}:status`);
        expect(call).not.toContain(`auth:blacklist:tenant:${tenantId}`);
      }
    });
  });

  describe('unblockTenantIngest', () => {
    it('clears blacklist and sets status to ACTIVE after cache invalidation', async () => {
      await adapter.unblockTenantIngest(tenantId);

      expect(mockPipeline.set).toHaveBeenCalledWith(
        `tenant:${tenantId}:status`,
        'ACTIVE',
      );
      expect(mockPipeline.del).toHaveBeenCalledWith(
        `auth:blacklist:tenant:${tenantId}`,
      );
      expect(mockPipeline.exec).toHaveBeenCalled();
    });
  });

  describe('retry behavior', () => {
    it('retries up to 3 times on transient Redis error before throwing', async () => {
      let attempts = 0;
      mockPipeline.exec.mockImplementation(async () => {
        attempts++;
        throw new Error('Connection lost');
      });

      await expect(adapter.blockTenantIngest(tenantId)).rejects.toThrow(
        'Connection lost',
      );
      expect(attempts).toBe(3);
    });
  });
});
