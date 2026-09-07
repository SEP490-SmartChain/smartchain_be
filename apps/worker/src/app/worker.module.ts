import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { AllocationModule } from '@smartchain/allocation';
import { DbModule } from '@smartchain/db';
import { DispatchModule } from '@smartchain/dispatch';
import { FanoutModule } from '@smartchain/fanout';
import { IamModule } from '@smartchain/iam';
import { RatingModule } from '@smartchain/rating';
import { ReconciliationModule } from '@smartchain/reconciliation';
import { TrackingModule } from '@smartchain/tracking';

/**
 * Worker chỉ *lắp ghép* các feature library — không chứa nghiệp vụ.
 * `type:app` chỉ được phụ thuộc `type:feature` và `type:infra`.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const redisUrl = config.getOrThrow<string>('REDIS_URL');
        const url = new URL(redisUrl);
        return {
          connection: {
            host: url.hostname,
            port: Number(url.port),
          },
        };
      },
    }),
    DbModule,
    IamModule,
    AllocationModule,
    RatingModule,
    DispatchModule,
    TrackingModule,
    ReconciliationModule,
    FanoutModule,
  ],
})
export class WorkerModule {}
