import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { TokenBlacklist } from '../ports/token-blacklist.port';

@Injectable()
export class RedisTokenBlacklist
  extends TokenBlacklist
  implements OnModuleDestroy
{
  private readonly redis: Redis;

  constructor(config: ConfigService) {
    super();
    const redisUrl = config.getOrThrow<string>('REDIS_URL');
    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: false,
      lazyConnect: false,
    });
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.redis.quit();
    } catch {
      // Ignored if Redis connection was already closed
    }
  }

  async add(token: string, ttlSeconds: number): Promise<void> {
    if (ttlSeconds > 0) {
      await this.redis.set(`auth:blacklist:${token}`, '1', 'EX', ttlSeconds);
    }
  }

  async has(token: string): Promise<boolean> {
    const val = await this.redis.get(`auth:blacklist:${token}`);
    return val === '1';
  }

  async isTenantBlacklisted(tenantId: string): Promise<boolean> {
    const [blacklistVal, tenantStatus] = await Promise.all([
      this.redis.get(`auth:blacklist:tenant:${tenantId}`),
      this.redis.get(`tenant:${tenantId}:status`),
    ]);
    return blacklistVal === '1' || tenantStatus === 'SUSPENDED';
  }
}
