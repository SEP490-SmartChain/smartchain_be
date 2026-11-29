import { Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { ApplicationError } from '@orca/shared';

import type { QuoteActor } from '../shared/entities';
import { EstimateLimitPort } from '../shared/ports';

const CONSUME_SCRIPT = `
local userKey = KEYS[1]
local tenantKey = KEYS[2]
local units = tonumber(ARGV[1])
local userLimit = tonumber(ARGV[2])
local tenantLimit = tonumber(ARGV[3])
local windowSec = tonumber(ARGV[4])

local uCurr = tonumber(redis.call('GET', userKey) or '0')
local tCurr = tonumber(redis.call('GET', tenantKey) or '0')

if uCurr + units > userLimit then
  local ttl = tonumber(redis.call('TTL', userKey))
  if ttl < 1 then ttl = windowSec end
  return {0, ttl}
end

if tCurr + units > tenantLimit then
  local ttl = tonumber(redis.call('TTL', tenantKey))
  if ttl < 1 then ttl = windowSec end
  return {0, ttl}
end

local nextU = redis.call('INCRBY', userKey, units)
if nextU == units then
  redis.call('EXPIRE', userKey, windowSec)
end

local nextT = redis.call('INCRBY', tenantKey, units)
if nextT == units then
  redis.call('EXPIRE', tenantKey, windowSec)
end

return {1, 0}
`;

@Injectable()
export class RedisSellerFreightRateLimiter
  implements EstimateLimitPort, OnModuleDestroy
{
  private readonly redis: Redis | null;
  private readonly ownsRedis: boolean;
  private readonly userLimit: number;
  private readonly tenantLimit: number;
  private readonly windowSeconds: number;

  constructor(config: ConfigService, @Optional() redisClient?: Redis) {
    if (redisClient) {
      this.redis = redisClient;
      this.ownsRedis = false;
    } else {
      const redisUrl = config.get<string>('REDIS_URL');
      if (redisUrl) {
        this.redis = new Redis(redisUrl, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
        });
        this.redis.on('error', () => undefined);
      } else {
        this.redis = null;
      }
      this.ownsRedis = true;
    }

    this.userLimit = this.positiveInt(
      config.get<number | string>('SELLER_FREIGHT_USER_LIMIT_PER_MIN'),
      10,
    );
    this.tenantLimit = this.positiveInt(
      config.get<number | string>('SELLER_FREIGHT_TENANT_LIMIT_PER_MIN'),
      60,
    );
    this.windowSeconds = this.positiveInt(
      config.get<number | string>('SELLER_FREIGHT_LIMIT_WINDOW_SECONDS'),
      60,
    );
  }

  async consume(actor: QuoteActor, rawUnits = 1): Promise<void> {
    const units = Math.max(1, Math.trunc(rawUnits));
    if (!this.redis) {
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'FREIGHT_ESTIMATE.RATE_LIMITER_UNAVAILABLE',
        message: 'Freight rate limiter Redis dependency is unavailable',
        retryable: true,
      });
    }

    const userKey = `orca:rl:seller-freight:user:${actor.sellerUserId}`;
    const tenantKey = `orca:rl:seller-freight:tenant:${actor.tenantId}`;

    let rawResult: unknown;
    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }
      rawResult = await this.redis.eval(
        CONSUME_SCRIPT,
        2,
        userKey,
        tenantKey,
        String(units),
        String(this.userLimit),
        String(this.tenantLimit),
        String(this.windowSeconds),
      );
    } catch (error) {
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'FREIGHT_ESTIMATE.RATE_LIMITER_UNAVAILABLE',
        message: 'Freight rate limiter Redis call failed',
        retryable: true,
        cause: error,
      });
    }

    const tuple = Array.isArray(rawResult) ? rawResult : [];
    const allowed = Number(tuple[0]) === 1;
    const retryAfter = Math.max(1, Number(tuple[1]) || this.windowSeconds);
    if (!allowed) {
      throw new ApplicationError({
        category: 'RATE_LIMIT',
        code: 'FREIGHT_ESTIMATE.RATE_LIMITED',
        message: 'Seller freight lookup rate limit exceeded',
        details: { retryAfter },
        retryable: true,
      });
    }
  }

  async onModuleDestroy(): Promise<void> {
    const client = this.redis;
    if (!this.ownsRedis || !client) return;
    // QUIT is a command and would start a lazy connection during shutdown.
    if (client.status !== 'ready') {
      client.disconnect();
      return;
    }
    try {
      await client.quit();
    } catch {
      client.disconnect();
    }
  }

  private positiveInt(
    raw: number | string | undefined,
    fallback: number,
  ): number {
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : fallback;
  }
}
