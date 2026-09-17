import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { parseRedisConnection } from '@smartchain/shared';

import { passwordResetUnavailable } from '../domain/password-reset.errors';
import { PasswordResetRateLimiter } from '../ports/password-reset-rate-limiter.port';

const IP_RATE_LIMIT_LUA = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
if n > tonumber(ARGV[2]) then return 0 end
return 1
`;

const EMAIL_RATE_LIMIT_LUA = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
local n = tonumber(redis.call('GET', KEYS[2]) or '0')
if n >= tonumber(ARGV[3]) then return 0 end
redis.call('SET', KEYS[1], '1', 'EX', ARGV[1])
local changed = redis.call('INCR', KEYS[2])
if changed == 1 then redis.call('EXPIRE', KEYS[2], ARGV[2]) end
return 1
`;

export const IP_LIMIT_MAX = 20;
export const IP_LIMIT_TTL_SECONDS = 900;

export const EMAIL_COOLDOWN_TTL_SECONDS = 60;
export const EMAIL_HOUR_LIMIT_MAX = 5;
export const EMAIL_HOUR_LIMIT_TTL_SECONDS = 3600;

export const CONFIRM_ATTEMPT_LIMIT_MAX = 20;
export const CONFIRM_ATTEMPT_LIMIT_TTL_SECONDS = 900;

@Injectable()
export class RedisPasswordResetRateLimiter
  extends PasswordResetRateLimiter
  implements OnModuleDestroy
{
  private readonly logger = new Logger(RedisPasswordResetRateLimiter.name);
  private readonly redis: Redis;
  private readonly isInternalClient: boolean;

  constructor(configService: ConfigService, @Optional() redisClient?: Redis) {
    super();
    if (redisClient) {
      this.redis = redisClient;
      this.isInternalClient = false;
    } else {
      const redisUrl = configService.get<string>(
        'REDIS_URL',
        'redis://127.0.0.1:6379',
      );
      const parsed = parseRedisConnection(redisUrl);
      this.redis = new Redis({
        ...parsed,
        maxRetriesPerRequest: 3,
        connectTimeout: 5000,
        enableAutoPipelining: true,
      });
      this.isInternalClient = true;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.isInternalClient) {
      try {
        await this.redis.quit();
      } catch {
        this.redis.disconnect();
      }
    }
  }

  override async consumeIp(ipDigest: string): Promise<boolean> {
    const key = `iam:password-reset:ip:${ipDigest}`;
    try {
      const result = await this.redis.eval(
        IP_RATE_LIMIT_LUA,
        1,
        key,
        IP_LIMIT_TTL_SECONDS,
        IP_LIMIT_MAX,
      );
      return Number(result) === 1;
    } catch (error) {
      this.logger.error('Redis IP rate limiter failed', error);
      throw passwordResetUnavailable(error);
    }
  }

  override async consumeConfirmAttempt(ipDigest: string): Promise<boolean> {
    const key = `iam:password-reset:confirm-ip:${ipDigest}`;
    try {
      const result = await this.redis.eval(
        IP_RATE_LIMIT_LUA,
        1,
        key,
        CONFIRM_ATTEMPT_LIMIT_TTL_SECONDS,
        CONFIRM_ATTEMPT_LIMIT_MAX,
      );
      return Number(result) === 1;
    } catch (error) {
      this.logger.error('Redis confirm-attempt rate limiter failed', error);
      throw passwordResetUnavailable(error);
    }
  }

  override async reserveEmail(emailDigest: string): Promise<boolean> {
    const cooldownKey = `iam:password-reset:email:${emailDigest}:cooldown`;
    const hourKey = `iam:password-reset:email:${emailDigest}:hour`;

    try {
      const result = await this.redis.eval(
        EMAIL_RATE_LIMIT_LUA,
        2,
        cooldownKey,
        hourKey,
        EMAIL_COOLDOWN_TTL_SECONDS,
        EMAIL_HOUR_LIMIT_TTL_SECONDS,
        EMAIL_HOUR_LIMIT_MAX,
      );
      return Number(result) === 1;
    } catch (error) {
      this.logger.error('Redis email rate limiter failed', error);
      throw passwordResetUnavailable(error);
    }
  }
}
