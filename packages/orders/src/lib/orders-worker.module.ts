import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { DbModule } from '@smartchain/db';

import { ORDER_NORMALIZE_QUEUE } from './domain/order-intake.types';
import { OrderNormalizeProcessor } from './processors/order-normalize.processor';
import { OrderNormalizerService } from './services/order-normalizer.service';
import { OrderOutboxRelayService } from './services/order-outbox-relay.service';

@Module({
  imports: [
    DbModule,
    BullModule.registerQueue({ name: ORDER_NORMALIZE_QUEUE }),
  ],
  providers: [
    OrderNormalizerService,
    OrderNormalizeProcessor,
    OrderOutboxRelayService,
  ],
})
export class OrdersWorkerModule {}
