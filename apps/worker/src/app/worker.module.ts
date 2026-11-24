import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { AllocationWorkerModule } from '@orca/allocation';
import { RulesModule } from '@orca/rules';
import { CatalogModule } from '@orca/catalog';
import { BillingWorkerModule } from '@orca/billing';
import { DbModule } from '@orca/db';
import { DispatchWorkerModule } from '@orca/dispatch';
import { UploadModule } from '@orca/uploads';
import { FanoutWorkerModule } from '@orca/fanout';
import { IamWorkerModule } from '@orca/iam';
import {
  DemandForecastWorkerModule,
  InboundPutawayWorkerModule,
  ReceiptBillingWorkerModule,
  InventoryWorkerModule,
  ReturnsWorkerModule,
  ExpiryWorkerModule,
} from '@orca/inventory';
import { OrdersWorkerModule } from '@orca/orders';
import {
  DemandForecastProviderModule,
  FulfillmentSlaRiskProviderModule,
  OperationsWorkerModule,
} from '@orca/platform';
import { RatingModule } from '@orca/rating';
import {
  ReconciliationModule,
  ReconciliationWorkerModule,
  ClaimsWorkerModule,
} from '@orca/reconciliation';
import { createBullAsyncOptions } from '@orca/shared';
import {
  FulfillmentSlaRiskWorkerModule,
  TrackingModule,
  TrackingWorkerModule,
} from '@orca/tracking';

import { CarrierHealthProbeService } from './carrier-health-probe.service';
import { WorkerHeartbeatService } from './worker-heartbeat.service';
import { workerEnvironmentSchema } from './environment.schema';
import { RateIntelligenceWorkerModule } from './rate-collection-worker.module';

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
    OperationsWorkerModule,
    InventoryWorkerModule,
    ReturnsWorkerModule,
    ExpiryWorkerModule,
    DemandForecastWorkerModule.register(DemandForecastProviderModule),
    InboundPutawayWorkerModule,
    AllocationWorkerModule.register([
      RatingModule,
      RulesModule.register({ imports: [CatalogModule] }),
    ]),
    ReceiptBillingWorkerModule,
    RatingModule,
    DispatchWorkerModule.register({ imports: [UploadModule] }),
    TrackingModule.register({ imports: [UploadModule] }),
    TrackingWorkerModule,
    FulfillmentSlaRiskWorkerModule.register(FulfillmentSlaRiskProviderModule),
    ReconciliationModule.register({ imports: [UploadModule] }),
    ReconciliationWorkerModule.register({ imports: [UploadModule] }),
    ClaimsWorkerModule.register(BillingWorkerModule),
    FanoutWorkerModule,
    RateIntelligenceWorkerModule,
  ],
  providers: [WorkerHeartbeatService, CarrierHealthProbeService],
})
export class WorkerModule {}
