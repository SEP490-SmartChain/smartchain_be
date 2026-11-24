import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { aiInteger } from '../ai-gateway.config';

// Redis TIME is shared across API replicas. Separate key isolates UC-166 quota from other AI features.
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

const QUOTA_KEY_PREFIX = 'orca:ai:sla-risk-explanation:utc';
const DEFAULT_DAILY_LIMIT = 500;
const MAX_DAILY_LIMIT = 50_000;

@Injectable()
export class FulfillmentSlaRiskExplanationQuota implements OnModuleDestroy {
  private redis?: Redis;
  private ready?: Promise<unknown>;

  constructor(private readonly config: ConfigService) {}

  async consume(): Promise<boolean> {
    const maximum = aiInteger(
      this.config,
      'FULFILLMENT_SLA_RISK_EXPLANATION_DAILY_LIMIT',
      DEFAULT_DAILY_LIMIT,
      MAX_DAILY_LIMIT,
    );
    if (!this.redis || this.redis.status === 'end') {
      const url = this.config.get<string>('REDIS_URL');
      if (!url) {
        throw new Error('UC-166 explanation quota store unavailable.');
      }
      this.redis = new Redis(url, {
        lazyConnect: true,
        maxRetriesPerRequest: 0,
        connectTimeout: 1500,
        commandTimeout: 1500,
        enableOfflineQueue: false,
        retryStrategy: () => null,
      });
      this.redis.on('error', () => undefined); // Never log Redis URLs or credentials.
      this.ready = this.redis.connect();
    }
    await this.ready;
    const result: unknown = await this.redis.eval(
      CONSUME_DAILY_QUOTA,
      1,
      QUOTA_KEY_PREFIX,
      maximum,
    );
    if (result !== 0 && result !== 1) {
      throw new Error(
        'UC-166 explanation quota store returned invalid result.',
      );
    }
    return result === 1;
  }

  async onModuleDestroy(): Promise<void> {
    this.redis?.disconnect();
  }
}
