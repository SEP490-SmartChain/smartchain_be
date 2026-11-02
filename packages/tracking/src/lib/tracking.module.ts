import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@orca/db';

import { CarrierWebhookService } from './services/carrier-webhook.service';
import { SlaMonitorService } from './services/sla-monitor.service';
import { TrackingService } from './services/tracking.service';

/**
 * TrackingModule — public API của package `@orca/tracking`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [ConfigModule, DbModule],
  controllers: [],
  providers: [TrackingService, CarrierWebhookService, SlaMonitorService],
  exports: [TrackingService, CarrierWebhookService, SlaMonitorService],
})
export class TrackingModule {}
