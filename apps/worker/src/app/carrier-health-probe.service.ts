import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@orca/db';
import { getCarrierHealthKey, RealtimeEventBusPort } from '@orca/shared';
import Redis from 'ioredis';

/** Carriers apps/mock3pl emulates; others have no simulator and report UNKNOWN. */
const SIMULATED_CARRIERS: readonly string[] = ['GHN', 'GHTK', 'VIETTEL_POST'];

export interface CarrierHealthPayload {
  status: 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'UNKNOWN';
  latencyMs: number;
  lastCheck: string;
}

@Injectable()
export class CarrierHealthProbeService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(CarrierHealthProbeService.name);
  private redis: Redis | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly probeIntervalMs = 60_000;
  private readonly probeTimeoutMs = 3_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async onModuleInit(): Promise<void> {
    const redisUrl = this.configService.get<string>('REDIS_URL');
    if (!redisUrl) {
      this.logger.warn(
        'REDIS_URL is not set. Carrier health probing is disabled.',
      );
      return;
    }

    try {
      this.redis = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 3000,
        enableOfflineQueue: false,
      });
      await this.redis.connect().catch((err) => {
        this.logger.warn(
          `Initial Redis connection failed for carrier health probe: ${err}`,
        );
      });
    } catch (error) {
      this.logger.error(
        `Failed to initialize Redis for carrier health probe: ${error}`,
      );
    }

    // Run first probe shortly after startup
    setImmediate(() => {
      void this.probeAllCarriers();
    });

    // Schedule recurring probes
    this.timer = setInterval(() => {
      void this.probeAllCarriers();
    }, this.probeIntervalMs);

    this.logger.log('CarrierHealthProbeService initialized');
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.redis) {
      try {
        await this.redis.quit();
      } catch (error) {
        this.logger.debug(`Error during carrier probe teardown: ${error}`);
      }
    }
  }

  async probeAllCarriers(): Promise<void> {
    if (!this.redis) return;

    try {
      if (
        this.redis.status === 'wait' ||
        this.redis.status === 'close' ||
        this.redis.status === 'end'
      ) {
        await this.redis.connect().catch(() => undefined);
      }
      if (this.redis.status !== 'ready') return;

      const carriers = await this.prisma.carrier.findMany({
        where: { isActive: true, deletedAt: null },
        select: {
          id: true,
          code: true,
          name: true,
          endpoints: {
            where: { isActive: true, deletedAt: null },
            select: { id: true, baseUrl: true, environment: true },
          },
        },
      });

      const simulatorUrl = this.simulatorUrl();
      for (const carrier of carriers) {
        await this.probeSingleCarrier(
          carrier.id,
          carrier.code,
          simulatorUrl === undefined
            ? carrier.endpoints
            : SIMULATED_CARRIERS.includes(carrier.code) && simulatorUrl
              ? [
                  {
                    id: 'mock3pl',
                    baseUrl: simulatorUrl,
                    environment: 'SANDBOX',
                  },
                ]
              : [],
        );
      }
    } catch (error) {
      this.logger.error(`Error during carrier health probing cycle: ${error}`);
    }
  }

  /**
   * undefined: probe real carrier endpoints. A string ('' when unset) under
   * DISPATCH_CARRIER_TRANSPORT=MOCK3PL: report the simulator ORCA actually calls.
   */
  private simulatorUrl(): string | undefined {
    if (
      (this.configService.get<string>('DISPATCH_CARRIER_TRANSPORT') ??
        'CARRIER') !== 'MOCK3PL'
    )
      return undefined;
    return this.configService.get<string>('DISPATCH_MOCK3PL_URL') ?? '';
  }

  private async probeSingleCarrier(
    carrierId: string,
    carrierCode: string,
    endpoints: Array<{ id: string; baseUrl: string; environment: string }>,
  ): Promise<void> {
    if (!this.redis) return;

    const lastCheck = new Date().toISOString();

    if (endpoints.length === 0) {
      const payload: CarrierHealthPayload = {
        status: 'UNKNOWN',
        latencyMs: 0,
        lastCheck,
      };
      await this.saveCarrierHealth(carrierId, carrierCode, payload);
      return;
    }

    let maxLatency = 0;
    let anyEndpointUp = false;
    let isDegraded = false;

    for (const endpoint of endpoints) {
      const { status, latencyMs } = await this.probeEndpoint(endpoint.baseUrl);
      if (status === 'HEALTHY' || status === 'DEGRADED') {
        anyEndpointUp = true;
      }
      if (latencyMs > maxLatency) {
        maxLatency = latencyMs;
      }
      if (status === 'DEGRADED') {
        isDegraded = true;
      }
    }

    const overallStatus: 'HEALTHY' | 'DEGRADED' | 'DOWN' = !anyEndpointUp
      ? 'DOWN'
      : isDegraded
        ? 'DEGRADED'
        : 'HEALTHY';

    const payload: CarrierHealthPayload = {
      status: overallStatus,
      latencyMs: maxLatency,
      lastCheck,
    };

    await this.saveCarrierHealth(carrierId, carrierCode, payload);
    this.logger.debug(
      `Probed carrier ${carrierCode} (${carrierId}): status=${overallStatus}, latency=${maxLatency}ms`,
    );
  }

  private async probeEndpoint(
    baseUrl: string,
  ): Promise<{ status: 'HEALTHY' | 'DEGRADED' | 'DOWN'; latencyMs: number }> {
    const start = performance.now();
    try {
      const response = await fetch(baseUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(this.probeTimeoutMs),
        headers: {
          'User-Agent': 'orca-CarrierHealthProbe/1.0',
        },
      });
      const latencyMs = Math.round(performance.now() - start);

      if (response.status >= 500) {
        return { status: 'DOWN', latencyMs };
      }
      if (latencyMs > 1500) {
        return { status: 'DEGRADED', latencyMs };
      }
      return { status: 'HEALTHY', latencyMs };
    } catch {
      const latencyMs = Math.round(performance.now() - start);
      return { status: 'DOWN', latencyMs };
    }
  }

  private async saveCarrierHealth(
    carrierId: string,
    carrierCode: string,
    payload: CarrierHealthPayload,
  ): Promise<void> {
    if (!this.redis || this.redis.status !== 'ready') return;
    try {
      const key = getCarrierHealthKey(carrierId);
      const rawPrev =
        typeof this.redis.get === 'function'
          ? await this.redis.get(key).catch(() => null)
          : null;
      let previousStatus: string | null = null;
      if (rawPrev) {
        try {
          const parsed = JSON.parse(rawPrev) as { status?: unknown };
          if (typeof parsed.status === 'string') {
            previousStatus = parsed.status;
          }
        } catch {
          previousStatus = null;
        }
      }
      await this.redis.set(key, JSON.stringify(payload), 'EX', 86400);
      if (previousStatus && previousStatus !== payload.status) {
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `carrier-health:${carrierId}:${previousStatus}:${payload.status}:${payload.lastCheck}`,
            topic: 'carrier.health_changed',
            payload: {
              carrierId,
              carrierCode,
              previousStatus,
              status: payload.status,
              latencyMs: payload.latencyMs,
            },
          })
          .catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn(`Failed to write carrier health to Redis: ${error}`);
    }
  }
}
