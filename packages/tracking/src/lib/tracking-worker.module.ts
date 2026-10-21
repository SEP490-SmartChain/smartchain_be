import {
  Injectable,
  Logger,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { DbModule } from '@orca/db';

import { TrackingIngestService } from './services/tracking-ingest.service';

const POLL_MS = 1000;
const BATCH = 20;

/** Polls durable carrier receipts. Off unless TRACKING_INGEST_ENABLED=true (worker process only). */
@Injectable()
export class TrackingIngestRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TrackingIngestRunner.name);
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(
    private readonly ingest: TrackingIngestService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('TRACKING_INGEST_ENABLED') !== 'true') return;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let i = 0; i < BATCH; i += 1) {
        const outcome = await this.ingest.processOne();
        if (outcome === 'IDLE') break;
      }
    } catch {
      this.logger.warn({
        event: 'tracking_ingest_unavailable',
        code: 'TRACKING.INGEST_UNAVAILABLE',
      });
    } finally {
      this.running = false;
    }
  }
}

@Module({
  imports: [ConfigModule, DbModule],
  providers: [TrackingIngestService, TrackingIngestRunner],
})
export class TrackingWorkerModule {}
