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
      });
      await this.redis.connect();
      await this.emitHeartbeat();

      // Emit heartbeat every 10 seconds to refresh the 30-second TTL
      this.timer = setInterval(() => {
        void this.emitHeartbeat();
      }, 10_000);

      this.logger.log(
        `Worker heartbeat initialized for instance ${this.workerId}`,
      );
    } catch (error) {
      this.logger.error(`Failed to initialize worker heartbeat: ${error}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.redis) {
      try {
        const key = getWorkerHeartbeatKey(this.workerId);
        await this.redis.del(key);
        await this.redis.quit();
      } catch (error) {
        this.logger.debug(`Error during worker heartbeat teardown: ${error}`);
      }
    }
  }

  private async emitHeartbeat(): Promise<void> {
    if (!this.redis) return;

    try {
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
