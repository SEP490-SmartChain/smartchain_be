import { Module } from '@nestjs/common';

import { AllocationModule } from '@smartchain/allocation';
import { DbModule } from '@smartchain/db';
import { DispatchModule } from '@smartchain/dispatch';
import { FanoutModule } from '@smartchain/fanout';
import { RatingModule } from '@smartchain/rating';
import { ReconciliationModule } from '@smartchain/reconciliation';
import { TrackingModule } from '@smartchain/tracking';

/**
 * Worker chỉ *lắp ghép* các feature library — không chứa nghiệp vụ.
 * `type:app` chỉ được phụ thuộc `type:feature` và `type:infra`.
 */
@Module({
  imports: [
    DbModule,
    AllocationModule,
    RatingModule,
    DispatchModule,
    TrackingModule,
    ReconciliationModule,
    FanoutModule,
  ],
})
export class WorkerModule {}
