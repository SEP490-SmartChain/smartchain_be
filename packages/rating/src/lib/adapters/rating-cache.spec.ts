import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { RatingCache } from './rating-cache';

jest.mock('ioredis');
describe('RatingCache', () => {
  let cache: RatingCache,
    redis: jest.Mocked<Redis>,
    values: Map<string, string>;
  const valid = (v: unknown): v is { vnd: string } =>
    typeof v === 'object' &&
    v !== null &&
    'vnd' in v &&
    typeof v.vnd === 'string' &&
    /^\d+$/.test(v.vnd);
  beforeEach(() => {
    values = new Map();
    cache = new RatingCache(
      new ConfigService({ REDIS_URL: 'redis://127.0.0.1:1/15' }),
    );
    const instance = (
      Redis as jest.MockedClass<typeof Redis>
    ).mock.instances.at(-1);
    if (!instance) throw new Error('Missing test Redis');
    redis = jest.mocked(instance);
    Object.defineProperty(redis, 'status', {
      value: 'ready',
      configurable: true,
    });
    redis.get.mockImplementation(
      async (key) => values.get(String(key)) ?? null,
    );
    redis.set.mockImplementation(async (...args) => {
      values.set(String(args[0]), String(args[1]));
      return 'OK';
    });
  });
  afterEach(() => {
    cache.onModuleDestroy();
    jest.clearAllMocks();
  });
  it('hits cache only for the same actor, measurements and immutable versions', async () => {
    const compute = jest.fn(() => ({ vnd: '22000' }));
    await cache.load('actor1', { version: 1, weight: 1000 }, compute, valid);
    await cache.load('actor1', { version: 1, weight: 1000 }, compute, valid);
    expect(compute).toHaveBeenCalledTimes(1);
    await cache.load('actor2', { version: 1, weight: 1000 }, compute, valid);
    await cache.load('actor1', { version: 2, weight: 1000 }, compute, valid);
    expect(compute).toHaveBeenCalledTimes(3);
  });
  it('rejects corrupted results rather than treating numeric money as valid', async () => {
    const compute = jest.fn(() => ({ vnd: '22000' }));
    await cache.load('actor', { version: 1 }, compute, valid);
    for (const [key, raw] of values) {
      const wrapper = JSON.parse(raw) as {
        fingerprint: string;
        result: unknown;
      };
      values.set(key, JSON.stringify({ ...wrapper, result: { vnd: 0 } }));
    }
    expect(await cache.load('actor', { version: 1 }, compute, valid)).toEqual({
      vnd: '22000',
    });
    expect(compute).toHaveBeenCalledTimes(2);
  });
  it('uses the authoritative computation during Redis failure without returning zero', async () => {
    redis.get.mockRejectedValue(new Error('unavailable'));
    redis.set.mockRejectedValue(new Error('unavailable'));
    expect(
      await cache.load(
        'actor',
        { version: 1 },
        () => ({ vnd: '35000' }),
        valid,
      ),
    ).toEqual({ vnd: '35000' });
  });
});
