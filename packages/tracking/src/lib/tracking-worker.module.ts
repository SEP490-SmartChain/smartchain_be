import {
  Injectable,
  Logger,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { DbModule } from '@orca/db';

import { SlaMonitorService } from './services/sla-monitor.service';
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

const DEFAULT_SLA_SCAN_MS = 300_000;

/** SS-1319 / UC-104: periodic SLA scan. Off unless SLA_MONITOR_ENABLED=true (worker process only). */
@Injectable()
export class SlaMonitorRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SlaMonitorRunner.name);
  private initialTimer: ReturnType<typeof setTimeout> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(
    private readonly monitor: SlaMonitorService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('SLA_MONITOR_ENABLED') !== 'true') return;
    // Fail at boot on a bad threshold instead of on every tick.
    this.monitor.stallHours();
    const raw = Number(this.config.get<string>('SLA_SCAN_INTERVAL_MS'));
    const intervalMs =
      Number.isSafeInteger(raw) && raw >= 10_000 && raw <= 3_600_000
        ? raw
        : DEFAULT_SLA_SCAN_MS;
    this.initialTimer = setTimeout(() => void this.tick(new Date()), 0);
    this.initialTimer.unref();
    this.timer = setInterval(() => void this.tick(new Date()), intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.initialTimer) clearTimeout(this.initialTimer);
    if (this.timer) clearInterval(this.timer);
  }

  async tick(now: Date): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.monitor.scan(now);
    } catch {
      this.logger.warn({
        event: 'sla_scan_unavailable',
        code: 'SLA.SCAN_UNAVAILABLE',
      });
    } finally {
      this.running = false;
    }
  }
}

@Module({
  imports: [ConfigModule, DbModule],
  providers: [
    TrackingIngestService,
    TrackingIngestRunner,
    SlaMonitorService,
    SlaMonitorRunner,
  ],
})
export class TrackingWorkerModule {}
