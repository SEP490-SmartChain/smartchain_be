import { randomUUID } from 'node:crypto';
import os from 'node:os';

import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  getWorkerHeartbeatKey,
  WORKER_HEARTBEAT_TTL_SECONDS,
} from '@smartchain/shared';
import Redis from 'ioredis';

@Injectable()
export class WorkerHeartbeatService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHeartbeatService.name);
  private readonly workerId = randomUUID();
  private redis: Redis | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit(): Promise<void> {
    const redisUrl = this.configService.get<string>('REDIS_URL');
    if (!redisUrl) {
      this.logger.warn(
        'REDIS_URL is not set. Worker heartbeat is disabled in this instance.',
      );
      return;
    }

    try {
      this.redis = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 3000,
        enableOfflineQueue: false,
      });
      await this.redis.connect().catch((err) => {
        this.logger.warn(
          `Initial Redis connection failed for worker heartbeat: ${err}`,
        );
      });
      await this.emitHeartbeat();
    } catch (error) {
      this.logger.error(`Error initializing worker heartbeat: ${error}`);
    }

    // Always schedule heartbeat timer to refresh TTL and recover if Redis was down
    this.timer = setInterval(() => {
      void this.emitHeartbeat();
    }, 10_000);

    this.logger.log(`Worker heartbeat scheduled for instance ${this.workerId}`);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.redis) {
      try {
        if (this.redis.status === 'ready') {
          const key = getWorkerHeartbeatKey(this.workerId);
          await this.redis.del(key);
        }
        await this.redis.quit();
      } catch (error) {
        this.logger.debug(`Error during worker heartbeat teardown: ${error}`);
      }
    }
  }

  private async emitHeartbeat(): Promise<void> {
    if (!this.redis) return;

    try {
      if (
        this.redis.status === 'wait' ||
        this.redis.status === 'close' ||
        this.redis.status === 'end'
      ) {
        await this.redis.connect().catch(() => undefined);
      }
      if (this.redis.status !== 'ready') {
        return;
      }
      const key = getWorkerHeartbeatKey(this.workerId);
      const payload = JSON.stringify({
        workerId: this.workerId,
        pid: process.pid,
        hostname: os.hostname(),
        timestamp: Date.now(),
      });
      await this.redis.set(key, payload, 'EX', WORKER_HEARTBEAT_TTL_SECONDS);
    } catch (error) {
      this.logger.warn(`Failed to emit worker heartbeat: ${error}`);
    }
  }
}
