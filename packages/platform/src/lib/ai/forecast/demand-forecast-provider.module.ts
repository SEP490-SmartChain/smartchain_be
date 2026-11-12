import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DemandForecastModel } from '@orca/shared';
import { DemandForecastProvider } from './demand-forecast.provider';

@Module({
  imports: [ConfigModule],
  providers: [
    DemandForecastProvider,
    { provide: DemandForecastModel, useExisting: DemandForecastProvider },
  ],
  exports: [DemandForecastModel],
})
export class DemandForecastProviderModule {}
