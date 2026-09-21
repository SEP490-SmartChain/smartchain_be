import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';

import { RedisUploadRateLimiter } from './redis-upload-rate-limiter';

describe('RedisUploadRateLimiter', () => {
  const config = new ConfigService({
    S3_PRESIGN_RATE_LIMIT_MAX: 10,
    S3_PRESIGN_RATE_LIMIT_WINDOW_SECONDS: 60,
  });
  const redis = {
    eval: jest.fn(),
    quit: jest.fn(),
    disconnect: jest.fn(),
  } as unknown as Redis;

  beforeEach(() => jest.resetAllMocks());

  it('allows a request within the atomic Redis quota', async () => {
    jest.mocked(redis.eval).mockResolvedValue([1, 52]);
    const limiter = new RedisUploadRateLimiter(config, redis);

    await expect(limiter.consume('tenant-1', 'user-1')).resolves.toEqual({
      isAllowed: true,
      retryAfterSeconds: 52,
    });
    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      'upload:presign:tenant-1:user-1',
      60,
      10,
    );
  });

  it('returns the remaining window when the quota is exhausted', async () => {
    jest.mocked(redis.eval).mockResolvedValue([0, 21]);
    const limiter = new RedisUploadRateLimiter(config, redis);

    await expect(limiter.consume('tenant-1', 'user-1')).resolves.toEqual({
      isAllowed: false,
      retryAfterSeconds: 21,
    });
  });

  it('fails closed when Redis is unavailable', async () => {
    jest.mocked(redis.eval).mockRejectedValue(new Error('connection failed'));
    const limiter = new RedisUploadRateLimiter(config, redis);

    await expect(limiter.consume('tenant-1', 'user-1')).rejects.toMatchObject({
      code: 'UPLOAD.RATE_LIMITER_UNAVAILABLE',
      category: 'DEPENDENCY_UNAVAILABLE',
      retryable: true,
    });
  });
});
