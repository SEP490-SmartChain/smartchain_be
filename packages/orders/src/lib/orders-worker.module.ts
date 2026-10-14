import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { DbModule } from '@smartchain/db';
import { CatalogModule } from '@smartchain/catalog';

import { ORDER_NORMALIZE_QUEUE } from './domain/order-intake.types';
import { OrderNormalizeProcessor } from './processors/order-normalize.processor';
import { OrderNormalizerService } from './services/order-normalizer.service';
import { OrderOutboxRelayService } from './services/order-outbox-relay.service';

@Module({
  imports: [
    DbModule,
    CatalogModule,
    BullModule.registerQueue({ name: ORDER_NORMALIZE_QUEUE }),
  ],
  providers: [
    OrderNormalizerService,
    OrderNormalizeProcessor,
    OrderOutboxRelayService,
  ],
})
export class OrdersWorkerModule {}
