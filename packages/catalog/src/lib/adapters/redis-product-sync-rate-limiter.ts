import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { parseRedisConnection } from '@smartchain/shared';

import { productSyncRateLimiterUnavailable } from '../domain/product.errors';
import {
  ProductSyncRateLimiter,
  type ProductSyncRateLimitDecision,
} from '../ports/product-sync-rate-limiter.port';

const CONSUME_RATE_LIMIT_LUA = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
if count > tonumber(ARGV[2]) then return {0, ttl} end
return {1, ttl}
`;

/**
 * 120 lượt/60 giây ≈ 12.000 SKU/phút với lô tối đa 100 SKU: đủ nạp lần đầu vài
 * chục nghìn SKU trong vài phút, nhưng chặn được ERP gọi lặp vô hạn làm nghẽn DB.
 */
export const DEFAULT_CATALOG_SYNC_RATE_LIMIT_MAX = 120;
export const DEFAULT_CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS = 60;

function positiveIntegerConfig(
  config: ConfigService,
  key: string,
  fallback: number,
): number {
  const configured = config.get<number | string>(key, fallback);
  const value =
    typeof configured === 'number' ? configured : Number(configured);
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`${key} must be a positive integer.`);
  return value;
}

@Injectable()
export class RedisProductSyncRateLimiter
  extends ProductSyncRateLimiter
  implements OnModuleDestroy
{
  private readonly logger = new Logger(RedisProductSyncRateLimiter.name);
  private readonly redis: Redis;
  private readonly isInternalClient: boolean;
  private readonly maxRequests: number;
  private readonly windowSeconds: number;

  constructor(config: ConfigService, @Optional() redisClient?: Redis) {
    super();
    this.maxRequests = positiveIntegerConfig(
      config,
      'CATALOG_SYNC_RATE_LIMIT_MAX',
      DEFAULT_CATALOG_SYNC_RATE_LIMIT_MAX,
    );
    this.windowSeconds = positiveIntegerConfig(
      config,
      'CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS',
      DEFAULT_CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS,
    );

    if (redisClient) {
      this.redis = redisClient;
      this.isInternalClient = false;
      return;
    }

    const redisUrl = config.get<string>('REDIS_URL', 'redis://127.0.0.1:6379');
    this.redis = new Redis({
      ...parseRedisConnection(redisUrl),
      maxRetriesPerRequest: 3,
      connectTimeout: 5000,
      enableAutoPipelining: true,
    });
    this.isInternalClient = true;
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.isInternalClient) return;

    try {
      await this.redis.quit();
    } catch {
      this.redis.disconnect();
    }
  }

  override async consume(
    tenantId: string,
  ): Promise<ProductSyncRateLimitDecision> {
    // Nằm dưới `ratelimit:{tenantId}:*` để khoá tenant (suspend) dọn luôn bộ đếm này.
    const key = `ratelimit:${tenantId}:catalog-sync`;

    try {
      const result = await this.redis.eval(
        CONSUME_RATE_LIMIT_LUA,
        1,
        key,
        this.windowSeconds,
        this.maxRequests,
      );
      if (!Array.isArray(result) || result.length < 2) {
        throw new Error(
          'Redis returned an invalid catalog sync rate-limit result.',
        );
      }

      const isAllowed = Number(result[0]) === 1;
      const retryAfterSeconds = Number(result[1]);
      if (!Number.isFinite(retryAfterSeconds) || retryAfterSeconds < 1) {
        throw new Error(
          'Redis returned an invalid catalog sync rate-limit TTL.',
        );
      }

      return { isAllowed, retryAfterSeconds };
    } catch (error) {
      this.logger.error('Redis catalog sync rate limiter failed', error);
      throw productSyncRateLimiterUnavailable(error);
    }
  }
}
