import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { DbModule } from '@orca/db';

import { InventoryClock } from './adapters/inventory-clock';
import { DEMAND_FORECAST_QUEUE } from './demand-forecast.constants';
import { DemandForecastRunsService } from './services/demand-forecast-runs.service';

/** API-side producer for UC-164; the processor lives in DemandForecastWorkerModule. */
@Module({
  imports: [
    DbModule,
    BullModule.registerQueue({ name: DEMAND_FORECAST_QUEUE }),
  ],
  providers: [DemandForecastRunsService, InventoryClock],
  exports: [DemandForecastRunsService],
})
export class DemandForecastApiModule {}
