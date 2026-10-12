import { Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { parseRuleSnapshots } from '../domain/rule-snapshot';
import type { RoutingRuleSnapshot } from '../domain/rule-engine.types';
import { RuleSnapshotCache } from '../ports/rule-snapshot-cache';

export const RULE_SNAPSHOT_CACHE_TTL_SECONDS = 3600;
function key(id: string, version: number): string {
  return `orca:rules:ast:v1:${id}:${version}`;
}

@Injectable()
export class RedisRuleSnapshotCache
  extends RuleSnapshotCache
  implements OnModuleDestroy
{
  private readonly redis: Redis | null;
  constructor(@Optional() config?: ConfigService) {
    super();
    const url = config?.get<string>('REDIS_URL');
    this.redis = url
      ? new Redis(url, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          connectTimeout: 1000,
        })
      : null;
    // Redis is an optional cache. Event errors must not crash a committed policy operation.
    this.redis?.on('error', () => undefined);
  }

  override async get(
    id: string,
    version: number,
  ): Promise<RoutingRuleSnapshot | null> {
    if (!this.redis) return null;
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      const raw = await this.redis.get(key(id, version));
      if (!raw || raw.length > 100000) return null;
      const [snapshot] = parseRuleSnapshots([JSON.parse(raw) as unknown]);
      return snapshot?.id === id &&
        snapshot.version === version &&
        snapshot.isEnabled
        ? snapshot
        : null;
    } catch {
      return null;
    }
  }

  override async put(snapshot: RoutingRuleSnapshot): Promise<void> {
    if (!this.redis) return;
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      await this.redis.set(
        key(snapshot.id, snapshot.version),
        JSON.stringify(snapshot),
        'EX',
        RULE_SNAPSHOT_CACHE_TTL_SECONDS,
      );
    } catch {
      /* Database publication remains authoritative when the cache is down. */
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.redis?.disconnect();
  }
}
