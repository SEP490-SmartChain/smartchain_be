import { createHash } from 'node:crypto';

import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class RatingCache implements OnModuleDestroy {
  private readonly redis: Redis | null;
  constructor(config: ConfigService) {
    const url = config.get<string>('REDIS_URL');
    this.redis = url
      ? new Redis(url, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          connectTimeout: 1000,
        })
      : null;
  }
  private async connected() {
    if (this.redis?.status === 'wait') await this.redis.connect();
    return this.redis?.status === 'ready' ? this.redis : null;
  }
  async load<T>(
    scope: string,
    snapshot: unknown,
    compute: () => T,
    validate: (value: unknown) => value is T,
  ): Promise<T> {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(snapshot))
      .digest('hex');
    const key = `rating:v1:${scope}:${fingerprint}`;
    try {
      const redis = await this.connected();
      const raw = await redis?.get(key);
      if (raw) {
        const cached: unknown = JSON.parse(raw);
        if (
          typeof cached === 'object' &&
          cached !== null &&
          'fingerprint' in cached &&
          cached.fingerprint === fingerprint &&
          'result' in cached &&
          validate(cached.result)
        )
          return cached.result;
      }
    } catch {
      /* Authoritative database snapshot remains available during Redis outage. */
    }
    const result = compute();
    try {
      const redis = await this.connected();
      await redis?.set(key, JSON.stringify({ fingerprint, result }), 'EX', 300);
    } catch {
      /* Cache is optional, never a price source. */
    }
    return result;
  }
  onModuleDestroy() {
    this.redis?.disconnect();
  }
}
