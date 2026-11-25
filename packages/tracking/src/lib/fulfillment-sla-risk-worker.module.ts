import {
  Injectable,
  Logger,
  Module,
  type DynamicModule,
  type OnModuleDestroy,
  type OnModuleInit,
  type Type,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { DbModule } from '@orca/db';

import { FulfillmentSlaRiskService } from './services/fulfillment-sla-risk.service';

const DEFAULT_SLA_RISK_INTERVAL_MS = 300_000;

@Injectable()
export class FulfillmentSlaRiskRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FulfillmentSlaRiskRunner.name);
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(
    private readonly slaRisk: FulfillmentSlaRiskService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    try {
      const mode = this.slaRisk.mode();
      if (mode === 'off') return;
      this.slaRisk.pilotWarehouses();
      const raw = Number(
        this.config.get<string>('FULFILLMENT_SLA_RISK_INTERVAL_MS'),
      );
      const intervalMs =
        Number.isSafeInteger(raw) && raw >= 10_000 && raw <= 3_600_000
          ? raw
          : DEFAULT_SLA_RISK_INTERVAL_MS;
      this.timer = setInterval(() => void this.tick(new Date()), intervalMs);
      this.timer.unref();
    } catch {
      // Isolate UC-166 configuration errors to this feature so operational workers (incl. UC-104) always boot.
      this.logger.warn({
        event: 'sla_risk_runner_init_disabled',
        code: 'SLA_RISK.INIT_DISABLED',
      });
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(now: Date): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.slaRisk.runTick(now);
    } catch {
      this.logger.warn({
        event: 'sla_risk_tick_unavailable',
        code: 'SLA_RISK.TICK_UNAVAILABLE',
      });
    } finally {
      this.running = false;
    }
  }
}

@Module({})
export class FulfillmentSlaRiskWorkerModule {
  static register(providerModule: Type<unknown>): DynamicModule {
    return {
      module: FulfillmentSlaRiskWorkerModule,
      imports: [ConfigModule, DbModule, providerModule],
      providers: [FulfillmentSlaRiskService, FulfillmentSlaRiskRunner],
      exports: [FulfillmentSlaRiskService],
    };
  }
}
