import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@orca/db';
import { SmtpEmailTransport } from '@orca/iam';
import { WarehouseReturnNotifier } from './services/warehouse-return-notifier.service';

import { WebhookDeliveryTransport } from './adapters/webhook-delivery.transport';
import {
  WEBHOOK_DELIVERY_QUEUE,
  WebhookDeliveryConfig,
} from './config/webhook-delivery.config';
import { RealtimeNotificationsWorkerModule } from './realtime-notifications/runtime';
import { PrismaWebhookDeliveryRepository } from './repositories/prisma-webhook-delivery.repository';
import { WebhookDeliveryRepository } from './repositories/webhook-delivery.repository';
import { ChannelStockPublisher } from './services/channel-stock-publisher';
import { FanoutService } from './services/fanout.service';
import { SellerNotificationDispatcherService } from './services/seller-notification-dispatcher.service';
import { WebhookDeliveryProcessor } from './services/webhook-delivery.processor';

/** Worker-only wiring; API endpoint configuration never starts consumers. */
@Module({
  imports: [
    ConfigModule,
    DbModule,
    BullModule.registerQueue({ name: WEBHOOK_DELIVERY_QUEUE }),
    RealtimeNotificationsWorkerModule,
  ],
  providers: [
    SmtpEmailTransport,
    WarehouseReturnNotifier,
    WebhookDeliveryConfig,
    WebhookDeliveryTransport,
    FanoutService,
    SellerNotificationDispatcherService,
    WebhookDeliveryProcessor,
    ChannelStockPublisher,
    {
      provide: WebhookDeliveryRepository,
      useClass: PrismaWebhookDeliveryRepository,
    },
  ],
  exports: [FanoutService, RealtimeNotificationsWorkerModule],
})
export class FanoutWorkerModule {}
