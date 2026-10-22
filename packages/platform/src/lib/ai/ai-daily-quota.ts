import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { aiInteger } from './ai-gateway.config';

// Redis TIME is shared by all replicas. No host-clock drift or per-process cap.
const CONSUME_DAILY_QUOTA = `
local now = tonumber(redis.call('TIME')[1])
local day = math.floor(now / 86400)
local key = KEYS[1] .. ':' .. day
local count = tonumber(redis.call('GET', key) or '0')
if count >= tonumber(ARGV[1]) then return 0 end
redis.call('INCR', key)
redis.call('EXPIREAT', key, (day + 1) * 86400)
return 1
`;

/** Conservative platform-wide request cap, reset at UTC midnight. Failed or
 * uncertain provider attempts still consume quota; there is no automatic retry.
 */
@Injectable()
export class AiDailyQuota implements OnModuleDestroy {
  private redis?: Redis;
  private ready?: Promise<unknown>;

  constructor(private readonly config: ConfigService) {}

  async consume(): Promise<boolean> {
    const maximum = aiInteger(
      this.config,
      'AI_DAILY_REQUEST_LIMIT',
      100,
      10_000,
    );
    if (!this.redis || this.redis.status === 'end') {
      const url = this.config.get<string>('REDIS_URL');
      if (!url) throw new Error('AI quota store unavailable.');
      this.redis = new Redis(url, {
        lazyConnect: true,
        maxRetriesPerRequest: 0,
        connectTimeout: 2000,
        commandTimeout: 2000,
        enableOfflineQueue: false,
        retryStrategy: () => null,
      });
      this.redis.on('error', () => undefined); // Never log URLs/credentials.
      this.ready = this.redis.connect();
    }
    await this.ready;
    const result: unknown = await this.redis.eval(
      CONSUME_DAILY_QUOTA,
      1,
      'orca:ai:requests:utc',
      maximum,
    );
    if (result !== 0 && result !== 1) {
      throw new Error('AI quota store returned an invalid result.');
    }
    return result === 1;
  }

  async onModuleDestroy(): Promise<void> {
    this.redis?.disconnect();
  }
}
