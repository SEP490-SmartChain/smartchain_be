import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { makeActorScope } from '../shared/test-fixtures';
import { RedisSellerFreightRateLimiter } from './redis-seller-freight-rate-limiter';

jest.mock('ioredis', () => ({ __esModule: true, default: jest.fn() }));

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

  describe('onModuleDestroy', () => {
    function ownedClient(status: Redis['status']) {
      const client = {
        status,
        on: jest.fn(),
        quit: jest.fn(),
        disconnect: jest.fn(),
      };
      jest
        .mocked(Redis)
        .mockImplementationOnce(() => client as unknown as Redis);
      const limiter = new RedisSellerFreightRateLimiter(
        new ConfigService({ REDIS_URL: 'redis://localhost:6379' }),
      );
      return { limiter, client };
    }

    it.each(['wait', 'connecting', 'reconnecting'] as const)(
      'disconnects an owned %s client without sending a Redis command',
      async (status) => {
        const { limiter, client } = ownedClient(status);
        await limiter.onModuleDestroy();
        expect(client.quit).not.toHaveBeenCalled();
        expect(client.disconnect).toHaveBeenCalledTimes(1);
      },
    );

    it('awaits QUIT on a ready connection', async () => {
      const { limiter, client } = ownedClient('ready');
      client.quit.mockResolvedValue('OK');
      await limiter.onModuleDestroy();
      expect(client.quit).toHaveBeenCalledTimes(1);
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('disconnects a ready client if QUIT fails', async () => {
      const { limiter, client } = ownedClient('ready');
      client.quit.mockRejectedValue(new Error('Connection lost'));
      await limiter.onModuleDestroy();
      expect(client.disconnect).toHaveBeenCalledTimes(1);
    });

    it('leaves an injected client open for its owner', async () => {
      const client = {
        status: 'ready',
        quit: jest.fn(),
        disconnect: jest.fn(),
      };
      const limiter = new RedisSellerFreightRateLimiter(
        new ConfigService(),
        client as unknown as Redis,
      );
      await limiter.onModuleDestroy();
      expect(client.quit).not.toHaveBeenCalled();
      expect(client.disconnect).not.toHaveBeenCalled();
    });
  });
});
