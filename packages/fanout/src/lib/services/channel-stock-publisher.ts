import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '@orca/db';

export const CHANNEL_STOCK_SYSTEM_JOB = 'channel_stock_sync';
const BATCH = 500;
const MAX_BATCHES_PER_TICK = 20;
const DEFAULT_INTERVAL_MS = 60_000;

/**
 * SS-1317 / UC-70: turns committed inventory changes into versioned `stock.available_changed`
 * outbox events for sellers with a subscribed channel endpoint. Delivery, signing and retry stay
 * with the existing fanout; this runner never touches stock and a failure only delays channel sync.
 * Off unless CHANNEL_STOCK_SYNC_ENABLED=true (worker process only).
 */
@Injectable()
export class ChannelStockPublisher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ChannelStockPublisher.name);
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('CHANNEL_STOCK_SYNC_ENABLED') !== 'true')
      return;
    const raw = Number(
      this.config.get<string>('CHANNEL_STOCK_SYNC_INTERVAL_MS'),
    );
    const intervalMs =
      Number.isSafeInteger(raw) && raw >= 5_000 && raw <= 3_600_000
        ? raw
        : DEFAULT_INTERVAL_MS;
    this.timer = setInterval(() => void this.tick(new Date()), intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Publishes changed SKUs in bounded batches; returns how many events were written. */
  async publish(now: Date): Promise<number> {
    let total = 0;
    for (let batch = 0; batch < MAX_BATCHES_PER_TICK; batch += 1) {
      const rows = await this.prisma.withSystemJobContext(
        CHANNEL_STOCK_SYSTEM_JOB,
        'outbox.update',
        (tx) =>
          tx.$queryRaw<
            { published: number }[]
          >`SELECT orca_channel_stock_publish(${now}::timestamptz, ${BATCH}::integer) AS published`,
        { jobId: 'channel-stock-sync' },
      );
      const published = rows[0]?.published ?? 0;
      total += published;
      if (published < BATCH) break;
    }
    return total;
  }

  async tick(now: Date): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const published = await this.publish(now);
      if (published > 0)
        this.logger.log({ event: 'channel_stock_published', published });
    } catch {
      this.logger.warn({
        event: 'channel_stock_sync_unavailable',
        code: 'FANOUT.CHANNEL_STOCK_SYNC_UNAVAILABLE',
      });
    } finally {
      this.running = false;
    }
  }
}
