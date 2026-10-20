import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { AiDailyQuota } from './ai-daily-quota';

jest.mock('ioredis');

describe('AI daily quota adapter', () => {
  const client = {
    status: 'wait',
    connect: jest.fn(),
    eval: jest.fn(),
    disconnect: jest.fn(),
    on: jest.fn(),
  };
  const config = new ConfigService({
    REDIS_URL: 'redis://127.0.0.1:1/15',
    AI_DAILY_REQUEST_LIMIT: 7,
  });
  let quota: AiDailyQuota;
  beforeEach(() => {
    jest.clearAllMocks();
    client.status = 'wait';
    client.connect.mockResolvedValue(undefined);
    client.eval.mockResolvedValue(1);
    jest.mocked(Redis).mockImplementation(() => client as unknown as Redis);
    quota = new AiDailyQuota(config);
  });
  afterEach(async () => quota.onModuleDestroy());

  it('connects lazily, uses shared Redis time and caps requests atomically', async () => {
    expect(Redis).not.toHaveBeenCalled();
    await expect(quota.consume()).resolves.toBe(true);
    expect(client.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('TIME')"),
      1,
      'orca:ai:requests:utc',
      7,
    );
    expect(Redis).toHaveBeenCalledWith(
      'redis://127.0.0.1:1/15',
      expect.objectContaining({
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        commandTimeout: 2000,
      }),
    );
    client.eval.mockResolvedValue(0);
    await expect(quota.consume()).resolves.toBe(false);
    expect(client.connect).toHaveBeenCalledTimes(1);
  });

  it.each([null, 2, '1', NaN])(
    'fails closed for invalid Redis result (%s)',
    async (value) => {
      client.eval.mockResolvedValue(value);
      await expect(quota.consume()).rejects.toThrow(
        'AI quota store returned an invalid result.',
      );
    },
  );

  it('shares one connection attempt during concurrent first calls', async () => {
    await Promise.all(Array.from({ length: 10 }, () => quota.consume()));
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.eval).toHaveBeenCalledTimes(10);
  });

  it('can reconnect after an unavailable Redis client ends', async () => {
    client.connect.mockRejectedValueOnce(new Error('offline'));
    await expect(quota.consume()).rejects.toThrow('offline');
    client.status = 'end';
    await expect(quota.consume()).resolves.toBe(true);
    expect(Redis).toHaveBeenCalledTimes(2);
  });

  it.each([0, -1, 1.2, 10001, 'garbage'])(
    'rejects invalid quota settings (%s)',
    async (limit) => {
      const invalid = new AiDailyQuota(
        new ConfigService({ AI_DAILY_REQUEST_LIMIT: limit }),
      );
      await expect(invalid.consume()).rejects.toThrow(
        'AI configuration is invalid.',
      );
      expect(Redis).not.toHaveBeenCalled();
    },
  );
});
