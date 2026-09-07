import type { SharedBullAsyncConfiguration } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';

import { parseRedisConnection } from '../utils/redis';

export function createBullAsyncOptions(): SharedBullAsyncConfiguration {
  return {
    inject: [ConfigService],
    useFactory: (config: ConfigService) => ({
      connection: parseRedisConnection(config.getOrThrow<string>('REDIS_URL')),
    }),
  };
}
