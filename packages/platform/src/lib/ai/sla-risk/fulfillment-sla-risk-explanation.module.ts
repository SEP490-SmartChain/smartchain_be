import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { FulfillmentSlaRiskExplanationModel } from '@orca/shared';

import { FulfillmentSlaRiskExplanationQuota } from './fulfillment-sla-risk-explanation.quota';
import { GeminiFulfillmentSlaRiskExplanationProvider } from './gemini-fulfillment-sla-risk-explanation.provider';

@Module({
  imports: [ConfigModule],
  providers: [
    FulfillmentSlaRiskExplanationQuota,
    GeminiFulfillmentSlaRiskExplanationProvider,
    {
      provide: FulfillmentSlaRiskExplanationModel,
      useExisting: GeminiFulfillmentSlaRiskExplanationProvider,
    },
  ],
  exports: [FulfillmentSlaRiskExplanationModel],
})
export class FulfillmentSlaRiskExplanationModule {}
