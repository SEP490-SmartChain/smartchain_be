import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { DemandForecastModel } from '@orca/shared';

import { DemandForecastProvider } from './demand-forecast.provider';
import { GeminiDemandForecastProvider } from './gemini-demand-forecast.provider';
import { SearchGroundedDemandForecastProvider } from './search-grounded-demand-forecast.provider';

/** `http` (default) speaks the ORCA forecast contract; `gemini` uses Google Search grounding; `research` runs any model, optionally with web search. */
export function selectDemandForecastModel(
  config: ConfigService,
  http: DemandForecastProvider,
  gemini: GeminiDemandForecastProvider,
  research: SearchGroundedDemandForecastProvider,
): DemandForecastModel {
  const provider = config.get<string>('DEMAND_FORECAST_PROVIDER') || 'http';
  if (provider === 'http') return http;
  if (provider === 'gemini') return gemini;
  if (provider === 'research') return research;
  throw new Error('DEMAND_FORECAST_PROVIDER must be http, gemini or research');
}

@Module({
  imports: [ConfigModule],
  providers: [
    DemandForecastProvider,
    GeminiDemandForecastProvider,
    SearchGroundedDemandForecastProvider,
    {
      provide: DemandForecastModel,
      inject: [
        ConfigService,
        DemandForecastProvider,
        GeminiDemandForecastProvider,
        SearchGroundedDemandForecastProvider,
      ],
      useFactory: selectDemandForecastModel,
    },
  ],
  exports: [DemandForecastModel],
})
export class DemandForecastProviderModule {}
