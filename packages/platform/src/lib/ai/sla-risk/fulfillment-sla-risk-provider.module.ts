import { Module } from '@nestjs/common';

import { FulfillmentSlaRiskModel } from '@orca/shared';

import { FulfillmentSlaRiskProvider } from './fulfillment-sla-risk.provider';

@Module({
  providers: [
    FulfillmentSlaRiskProvider,
    {
      provide: FulfillmentSlaRiskModel,
      useExisting: FulfillmentSlaRiskProvider,
    },
  ],
  exports: [FulfillmentSlaRiskModel],
})
export class FulfillmentSlaRiskProviderModule {}
