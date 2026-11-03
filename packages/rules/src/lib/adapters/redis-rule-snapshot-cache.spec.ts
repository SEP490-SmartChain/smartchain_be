import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { parseRuleSnapshots } from '../domain/rule-snapshot';
import {
  RedisRuleSnapshotCache,
  RULE_SNAPSHOT_CACHE_TTL_SECONDS,
} from './redis-rule-snapshot-cache';

const snapshot = {
  id: '00000000-0000-4000-8000-000000000001',
  version: 2,
  kind: 'ALLOCATION',
  priority: 0,
  exceptionTenantId: null,
  isEnabled: true,
  condition: { kind: 'ALL', conditions: [] },
  action: { strategy: 'NEAREST_WAREHOUSE' },
};

describe('RedisRuleSnapshotCache', () => {
  let cache: RedisRuleSnapshotCache;
  beforeEach(() => {
    jest.spyOn(Redis.prototype, 'connect').mockResolvedValue(undefined);
    jest.spyOn(Redis.prototype, 'get').mockResolvedValue(null);
    jest.spyOn(Redis.prototype, 'set').mockResolvedValue('OK');
    cache = new RedisRuleSnapshotCache(
      new ConfigService({ REDIS_URL: 'redis://127.0.0.1:16379' }),
    );
  });
  afterEach(async () => {
    await cache.onModuleDestroy();
    jest.restoreAllMocks();
  });

  it('returns a validated immutable AST when ID and version match the cache key', async () => {
    jest
      .mocked(Redis.prototype.get)
      .mockResolvedValue(JSON.stringify(snapshot));
    const result = await cache.get(snapshot.id, 2);
    expect(result).toEqual(snapshot);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Redis.prototype.get).toHaveBeenCalledWith(
      `orca:rules:ast:v1:${snapshot.id}:2`,
    );
  });
  it.each([
    '{broken',
    JSON.stringify({ ...snapshot, version: 1 }),
    JSON.stringify({ ...snapshot, id: 'other-rule' }),
    JSON.stringify({ ...snapshot, isEnabled: false }),
    JSON.stringify({ ...snapshot, action: { strategy: 'EXECUTE_SQL' } }),
    'x'.repeat(100001),
  ])(
    'returns a cache miss instead of accepting invalid cached evidence',
    async (raw) => {
      jest.mocked(Redis.prototype.get).mockResolvedValue(raw);
      expect(await cache.get(snapshot.id, 2)).toBeNull();
    },
  );
  it('uses a bounded TTL and a version-specific key when populating the cache', async () => {
    const value = parseRuleSnapshots([snapshot])[0];
    if (!value) throw new Error('Fixture snapshot missing');
    await cache.put(value);
    expect(Redis.prototype.set).toHaveBeenCalledWith(
      `orca:rules:ast:v1:${snapshot.id}:2`,
      JSON.stringify(value),
      'EX',
      RULE_SNAPSHOT_CACHE_TTL_SECONDS,
    );
  });
  it('continues with a cache miss when Redis cannot read', async () => {
    jest
      .mocked(Redis.prototype.get)
      .mockRejectedValue(new Error('Synthetic Redis failure'));
    expect(await cache.get(snapshot.id, 2)).toBeNull();
  });
  it('does not fail publication when Redis cannot store the new immutable AST', async () => {
    jest
      .mocked(Redis.prototype.set)
      .mockRejectedValue(new Error('Synthetic Redis failure'));
    const value = parseRuleSnapshots([snapshot])[0];
    if (!value) throw new Error('Fixture snapshot missing');
    await expect(cache.put(value)).resolves.toBeUndefined();
  });
  it('allows database-only operation when Redis is not configured', async () => {
    const optional = new RedisRuleSnapshotCache();
    expect(await optional.get(snapshot.id, 2)).toBeNull();
    await optional.onModuleDestroy();
  });
});
