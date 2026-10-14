import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';

import { RedisProductSyncRateLimiter } from './redis-product-sync-rate-limiter';

describe('RedisProductSyncRateLimiter', () => {
  const redis = {
    eval: jest.fn(),
    quit: jest.fn(),
    disconnect: jest.fn(),
  } as unknown as Redis;

  beforeEach(() => jest.resetAllMocks());

  it('counts every sync call of a tenant in one Redis window shared by all its keys', async () => {
    jest.mocked(redis.eval).mockResolvedValue([1, 48]);
    const limiter = new RedisProductSyncRateLimiter(
      new ConfigService({
        CATALOG_SYNC_RATE_LIMIT_MAX: 30,
        CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS: 10,
      }),
      redis,
    );

    await expect(limiter.consume('tenant-1')).resolves.toEqual({
      isAllowed: true,
      retryAfterSeconds: 48,
    });
    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      'ratelimit:tenant-1:catalog-sync',
      10,
      30,
    );
  });

  it('defaults to 120 calls per 60 seconds when the quota is not configured', async () => {
    jest.mocked(redis.eval).mockResolvedValue([1, 60]);
    const limiter = new RedisProductSyncRateLimiter(
      new ConfigService({}),
      redis,
    );

    await limiter.consume('tenant-1');

    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      'ratelimit:tenant-1:catalog-sync',
      60,
      120,
    );
  });

  it('converts positive integer environment values before calling Redis', async () => {
    jest.mocked(redis.eval).mockResolvedValue([1, 10]);
    const limiter = new RedisProductSyncRateLimiter(
      new ConfigService({
        CATALOG_SYNC_RATE_LIMIT_MAX: '30',
        CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS: '10',
      }),
      redis,
    );

    await limiter.consume('tenant-1');

    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      'ratelimit:tenant-1:catalog-sync',
      10,
      30,
    );
  });

  it('returns the remaining window when the quota is exhausted', async () => {
    jest.mocked(redis.eval).mockResolvedValue([0, 17]);
    const limiter = new RedisProductSyncRateLimiter(
      new ConfigService({}),
      redis,
    );

    await expect(limiter.consume('tenant-1')).resolves.toEqual({
      isAllowed: false,
      retryAfterSeconds: 17,
    });
  });

  it.each([
    ['Redis is unavailable', () => Promise.reject(new Error('ECONNREFUSED'))],
    ['Redis returns a malformed result', () => Promise.resolve('OK')],
    ['Redis returns an expired window', () => Promise.resolve([1, 0])],
  ])('fails closed with a retryable 503 when %s', async (_case, reply) => {
    jest.mocked(redis.eval).mockImplementation(reply);
    const limiter = new RedisProductSyncRateLimiter(
      new ConfigService({}),
      redis,
    );

    await expect(limiter.consume('tenant-1')).rejects.toMatchObject({
      code: 'CATALOG.SYNC_RATE_LIMITER_UNAVAILABLE',
      category: 'DEPENDENCY_UNAVAILABLE',
      retryable: true,
    });
  });

  it('closes only the Redis connection it opened itself', async () => {
    const limiter = new RedisProductSyncRateLimiter(
      new ConfigService({}),
      redis,
    );

    await limiter.onModuleDestroy();

    expect(redis.quit).not.toHaveBeenCalled();
  });
});
