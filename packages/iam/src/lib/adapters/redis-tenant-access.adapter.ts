import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { TenantAccessCachePort } from '../ports/tenant-access-cache.port';

const MAX_REDIS_RETRIES = 3;
const INITIAL_RETRY_DELAY_MS = 100;
const BLACKLIST_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days matching refresh token lifetime

@Injectable()
export class RedisTenantAccessAdapter
  extends TenantAccessCachePort
  implements OnModuleDestroy
{
  private readonly logger = new Logger(RedisTenantAccessAdapter.name);
  private readonly redis: Redis | null = null;

  constructor(configService: ConfigService) {
    super();
    const redisUrl = configService.get<string>('REDIS_URL');
    if (redisUrl) {
      try {
        this.redis = new Redis(redisUrl, {
          maxRetriesPerRequest: 2,
          enableReadyCheck: false,
          lazyConnect: true,
        });
      } catch (err) {
        this.logger.warn(`Failed to initialize Redis client: ${err}`);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.quit();
      } catch {
        // Ignored on teardown
      }
    }
  }

  private async executeWithRetry<T>(
    operation: (client: Redis) => Promise<T>,
    operationName: string,
  ): Promise<T | null> {
    if (!this.redis) {
      this.logger.warn(
        `Redis not configured; skipping operation: ${operationName}`,
      );
      return null;
    }

    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_REDIS_RETRIES; attempt++) {
      try {
        return await operation(this.redis);
      } catch (err) {
        lastError = err;
        this.logger.warn(
          `Redis operation "${operationName}" attempt ${attempt}/${MAX_REDIS_RETRIES} failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        if (attempt < MAX_REDIS_RETRIES) {
          const delay = INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt - 1);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }

    this.logger.error(
      `Redis operation "${operationName}" exhausted all ${MAX_REDIS_RETRIES} retries.`,
      lastError instanceof Error ? lastError.stack : undefined,
    );
    throw lastError;
  }

  async blockTenantIngest(tenantId: string): Promise<void> {
    await this.executeWithRetry(async (client) => {
      // 1. Scan and invalidate all tenant cache, ratelimit, and API key tokens first
      await this.scanAndUnlinkKeys(client, `tenant:${tenantId}:*`);
      await this.scanAndUnlinkKeys(client, `ratelimit:${tenantId}:*`);
      await this.scanAndUnlinkKeys(client, `quota:${tenantId}:*`);
      await this.scanAndUnlinkKeys(client, `apikey:${tenantId}:*`);

      // 2. Set status and blacklist flags LAST so scan/unlink does not wipe them
      const pipeline = client.pipeline();
      // Flag tenant status for immediate API gateway / ingest rejection
      pipeline.set(`tenant:${tenantId}:status`, 'SUSPENDED');
      // Blacklist all current token checks belonging to this tenant
      pipeline.set(
        `auth:blacklist:tenant:${tenantId}`,
        '1',
        'EX',
        BLACKLIST_TTL_SECONDS,
      );
      await pipeline.exec();
    }, `blockTenantIngest(${tenantId})`);
  }

  async unblockTenantIngest(tenantId: string): Promise<void> {
    await this.executeWithRetry(async (client) => {
      // 1. Invalidate stale cache first
      await this.scanAndUnlinkKeys(client, `tenant:${tenantId}:*`);

      // 2. Clear blacklist and set status to ACTIVE
      const pipeline = client.pipeline();
      pipeline.set(`tenant:${tenantId}:status`, 'ACTIVE');
      pipeline.del(`auth:blacklist:tenant:${tenantId}`);
      await pipeline.exec();
    }, `unblockTenantIngest(${tenantId})`);
  }

  private async scanAndUnlinkKeys(
    client: Redis,
    pattern: string,
  ): Promise<void> {
    let cursor = '0';
    do {
      const [nextCursor, keys] = await client.scan(
        cursor,
        'MATCH',
        pattern,
        'COUNT',
        100,
      );
      cursor = nextCursor;
      if (keys.length > 0) {
        await client.unlink(...keys);
      }
    } while (cursor !== '0');
  }

  async getRealtimeQuota(
    tenantId: string,
    period: string,
    fallbackOrders: number,
    fallbackApiCalls: number,
  ): Promise<{ ordersUsed: number; apiCallsUsed: number }> {
    if (!this.redis) {
      return { ordersUsed: fallbackOrders, apiCallsUsed: fallbackApiCalls };
    }

    try {
      const orderKey = `usage:${tenantId}:${period}:orders`;
      const apiCallKey = `usage:${tenantId}:${period}:api_calls`;
      const [orderVal, apiVal] = await this.redis.mget(orderKey, apiCallKey);
      return {
        ordersUsed:
          orderVal !== null && orderVal !== undefined
            ? Number(orderVal)
            : fallbackOrders,
        apiCallsUsed:
          apiVal !== null && apiVal !== undefined
            ? Number(apiVal)
            : fallbackApiCalls,
      };
    } catch (err) {
      this.logger.debug(
        `Failed to fetch realtime quota from Redis for ${tenantId}: ${err}`,
      );
      return { ordersUsed: fallbackOrders, apiCallsUsed: fallbackApiCalls };
    }
  }

  async batchGetRealtimeQuotas(
    tenantIds: string[],
    period: string,
    fallbackMap: Map<string, { orderCount: number; apiCallCount: number }>,
  ): Promise<Map<string, { ordersUsed: number; apiCallsUsed: number }>> {
    const result = new Map<
      string,
      { ordersUsed: number; apiCallsUsed: number }
    >();
    if (tenantIds.length === 0) return result;

    if (!this.redis) {
      for (const id of tenantIds) {
        const fallback = fallbackMap.get(id) ?? {
          orderCount: 0,
          apiCallCount: 0,
        };
        result.set(id, {
          ordersUsed: fallback.orderCount,
          apiCallsUsed: fallback.apiCallCount,
        });
      }
      return result;
    }

    try {
      const keys: string[] = [];
      for (const id of tenantIds) {
        keys.push(
          `usage:${id}:${period}:orders`,
          `usage:${id}:${period}:api_calls`,
        );
      }
      const values = await this.redis.mget(...keys);
      tenantIds.forEach((id, i) => {
        const orderVal = values[i * 2];
        const apiVal = values[i * 2 + 1];
        const fallback = fallbackMap.get(id) ?? {
          orderCount: 0,
          apiCallCount: 0,
        };
        result.set(id, {
          ordersUsed:
            orderVal !== null && orderVal !== undefined
              ? Number(orderVal)
              : fallback.orderCount,
          apiCallsUsed:
            apiVal !== null && apiVal !== undefined
              ? Number(apiVal)
              : fallback.apiCallCount,
        });
      });
      return result;
    } catch (err) {
      this.logger.debug(
        `Failed to batch fetch realtime quotas from Redis: ${err}`,
      );
      for (const id of tenantIds) {
        const fallback = fallbackMap.get(id) ?? {
          orderCount: 0,
          apiCallCount: 0,
        };
        result.set(id, {
          ordersUsed: fallback.orderCount,
          apiCallsUsed: fallback.apiCallCount,
        });
      }
      return result;
    }
  }
}
