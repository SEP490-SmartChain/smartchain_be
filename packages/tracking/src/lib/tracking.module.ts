import {
  Injectable,
  Logger,
  Module,
  type DynamicModule,
  type ModuleMetadata,
  type OnModuleDestroy,
  type OnModuleInit,
  type Type,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { DbModule } from '@orca/db';
import { DispatchModule } from '@orca/dispatch';

import { CarrierWebhookService } from './services/carrier-webhook.service';
import { CarrierWebhookSettingsService } from './services/carrier-webhook-settings.service';
import { ReturnTrackingService } from './services/return-tracking.service';
import { SlaMonitorService } from './services/sla-monitor.service';
import { FulfillmentSlaRiskService } from './services/fulfillment-sla-risk.service';
import { TrackingService } from './services/tracking.service';

@Injectable()
class ReturnTrackingPoller implements OnModuleInit, OnModuleDestroy {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private readonly logger = new Logger(ReturnTrackingPoller.name);
  constructor(
    private readonly service: ReturnTrackingService,
    private readonly config: ConfigService,
  ) {}
  onModuleInit() {
    if (this.config.get<string>('DISPATCH_ENABLED') === 'true') {
      this.timer = setInterval(() => void this.tick(), 15000);
      this.timer.unref();
    }
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const r = await this.service.pollReturns();
      if (r.failed)
        this.logger.warn({
          code: 'TRACKING.RETURN_POLL_DEFERRED',
          count: r.failed,
        });
    } catch {
      this.logger.warn({ code: 'TRACKING.RETURN_POLL_UNAVAILABLE' });
    } finally {
      this.running = false;
    }
  }
}

/**
 * TrackingModule — public API của package `@orca/tracking`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 *
 * Import trực tiếp cho API (timeline, webhook, SLA); `register()` thêm phần
 * theo dõi vận đơn hoàn cho worker (cần dispatch).
 */
@Module({
  imports: [ConfigModule, DbModule],
  controllers: [],
  providers: [
    TrackingService,
    CarrierWebhookService,
    CarrierWebhookSettingsService,
    SlaMonitorService,
    FulfillmentSlaRiskService,
  ],
  exports: [
    TrackingService,
    CarrierWebhookService,
    CarrierWebhookSettingsService,
    SlaMonitorService,
    FulfillmentSlaRiskService,
  ],
})
export class TrackingModule {
  static register(options: {
    imports: NonNullable<ModuleMetadata['imports']>;
  }): DynamicModule {
    return {
      module: TrackingModule,
      imports: [DispatchModule.register(options)],
      providers: [ReturnTrackingService, ReturnTrackingPoller],
      exports: [ReturnTrackingService],
    };
  }

  static withExplanation(...providerModules: Type<unknown>[]): DynamicModule {
    return {
      module: TrackingModule,
      imports: [...providerModules],
    };
  }
}
