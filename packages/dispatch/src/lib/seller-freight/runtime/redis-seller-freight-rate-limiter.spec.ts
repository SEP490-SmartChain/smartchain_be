import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';

import { makeActorScope } from '../shared/test-fixtures';
import { RedisSellerFreightRateLimiter } from './redis-seller-freight-rate-limiter';

describe('RedisSellerFreightRateLimiter', () => {
  it('enforces per-user and per-tenant limits withRetryAfter and consumes multi-unit batch budgets', async () => {
    const evalMock = jest
      .fn()
      .mockResolvedValueOnce([1, 0])
      .mockResolvedValueOnce([0, 42]);
    const limiter = new RedisSellerFreightRateLimiter(
      new ConfigService({
        SELLER_FREIGHT_USER_LIMIT_PER_MIN: '10',
        SELLER_FREIGHT_TENANT_LIMIT_PER_MIN: '60',
      }),
      { eval: evalMock } as unknown as Redis,
    );

    const actor = makeActorScope();
    await limiter.consume(actor, 3);
    expect(evalMock).toHaveBeenCalledWith(
      expect.any(String),
      2,
      `orca:rl:seller-freight:user:${actor.sellerUserId}`,
      `orca:rl:seller-freight:tenant:${actor.tenantId}`,
      '3',
      '10',
      '60',
      '60',
    );

    await expect(limiter.consume(actor, 8)).rejects.toMatchObject({
      category: 'RATE_LIMIT',
      code: 'FREIGHT_ESTIMATE.RATE_LIMITED',
      details: { retryAfter: 42 },
    });
  });

  it('fails closed with 503 DEPENDENCY_UNAVAILABLE when Redis errors', async () => {
    const limiter = new RedisSellerFreightRateLimiter(new ConfigService(), {
      eval: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    } as unknown as Redis);

    await expect(limiter.consume(makeActorScope(), 1)).rejects.toMatchObject({
      category: 'DEPENDENCY_UNAVAILABLE',
      code: 'FREIGHT_ESTIMATE.RATE_LIMITER_UNAVAILABLE',
    });
  });
});
