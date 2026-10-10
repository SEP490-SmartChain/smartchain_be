import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { AllocationModule } from '@smartchain/allocation';
import { DbModule } from '@smartchain/db';
import { DispatchModule } from '@smartchain/dispatch';
import { FanoutModule } from '@smartchain/fanout';
import { IamWorkerModule } from '@smartchain/iam';
import { InventoryWorkerModule } from '@smartchain/inventory';
import { OrdersWorkerModule } from '@smartchain/orders';
import { RatingModule } from '@smartchain/rating';
import { ReconciliationModule } from '@smartchain/reconciliation';
import { createBullAsyncOptions } from '@smartchain/shared';
import { TrackingModule } from '@smartchain/tracking';

import { CarrierHealthProbeService } from './carrier-health-probe.service';
import { WorkerHeartbeatService } from './worker-heartbeat.service';

/**
 * Worker chỉ *lắp ghép* các feature library — không chứa nghiệp vụ.
 * `type:app` chỉ được phụ thuộc `type:feature` và `type:infra`.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    BullModule.forRootAsync(createBullAsyncOptions()),
    DbModule,
    IamWorkerModule,
    OrdersWorkerModule,
    InventoryWorkerModule,
    AllocationModule,
    RatingModule,
    DispatchModule,
    TrackingModule,
    ReconciliationModule,
    FanoutModule,
  ],
  providers: [WorkerHeartbeatService, CarrierHealthProbeService],
})
export class WorkerModule {}
