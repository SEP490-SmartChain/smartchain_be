import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { AllocationModule } from '@smartchain/allocation';
import { BillingWorkerModule } from '@smartchain/billing';
import { DbModule } from '@smartchain/db';
import { DispatchWorkerModule } from '@smartchain/dispatch';
import { UploadModule } from '@smartchain/uploads';
import { FanoutWorkerModule } from '@smartchain/fanout';
import { IamWorkerModule } from '@smartchain/iam';
import {
  InboundPutawayWorkerModule,
  InventoryWorkerModule,
  ExpiryWorkerModule,
} from '@smartchain/inventory';
import { OrdersWorkerModule } from '@smartchain/orders';
import { RatingModule } from '@smartchain/rating';
import { ReconciliationModule } from '@smartchain/reconciliation';
import { createBullAsyncOptions } from '@smartchain/shared';
import { TrackingModule } from '@smartchain/tracking';

import { CarrierHealthProbeService } from './carrier-health-probe.service';
import { WorkerHeartbeatService } from './worker-heartbeat.service';
import { workerEnvironmentSchema } from './environment.schema';

/**
 * Worker chỉ *lắp ghép* các feature library — không chứa nghiệp vụ.
 * `type:app` chỉ được phụ thuộc `type:feature` và `type:infra`.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: workerEnvironmentSchema,
      validationOptions: { abortEarly: false, allowUnknown: true },
    }),
    BullModule.forRootAsync(createBullAsyncOptions()),
    DbModule,
    BillingWorkerModule,
    IamWorkerModule,
    OrdersWorkerModule,
    InventoryWorkerModule,
    ExpiryWorkerModule,
    InboundPutawayWorkerModule,
    AllocationModule,
    RatingModule,
    DispatchWorkerModule.register({ imports: [UploadModule] }),
    TrackingModule,
    ReconciliationModule,
    FanoutWorkerModule,
  ],
  providers: [WorkerHeartbeatService, CarrierHealthProbeService],
})
export class WorkerModule {}
