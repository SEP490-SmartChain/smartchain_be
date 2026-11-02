import {
  Injectable,
  Logger,
  Module,
  type DynamicModule,
  type ModuleMetadata,
  type OnModuleInit,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService, ConfigModule } from '@nestjs/config';
import { DbModule } from '@orca/db';
import { DispatchModule } from '@orca/dispatch';
import { TrackingService } from './services/tracking.service';
@Injectable()
class ReturnTrackingPoller implements OnModuleInit, OnModuleDestroy {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private readonly logger = new Logger(ReturnTrackingPoller.name);
  constructor(
    private readonly service: TrackingService,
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
@Module({})
export class TrackingModule {
  static register(options: {
    imports: NonNullable<ModuleMetadata['imports']>;
  }): DynamicModule {
    return {
      module: TrackingModule,
      imports: [DbModule, ConfigModule, DispatchModule.register(options)],
      providers: [TrackingService, ReturnTrackingPoller],
      exports: [TrackingService],
    };
  }
}
