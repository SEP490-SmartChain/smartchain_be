import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { WORKER_HEARTBEAT_KEY_PREFIX } from '@orca/shared';
import type { OrcaDatabaseContext } from '@orca/db';
import { ReportClock, reportError } from '../domain/report-range';
import type {
  ReportMetricDto,
  ReportSectionDto,
  ReportViewDto,
} from '../dto/report-query.dto';
import { ReportQueryService } from './report-query.service';

@Injectable()
export class ReportHealthService implements OnModuleDestroy {
  private readonly redis: Redis | null;
  constructor(
    config: ConfigService,
    private readonly reports: ReportQueryService,
    private readonly clock: ReportClock,
  ) {
    const url = config.get<string>('REDIS_URL');
    this.redis = url
      ? new Redis(url, {
          lazyConnect: true,
          connectTimeout: 1500,
          commandTimeout: 2000,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
        })
      : null;
    this.redis?.on('error', () => undefined);
  }
  private async keys(pattern: string): Promise<string[]> {
    if (!this.redis) return [];
    const keys = new Set<string>();
    let cursor = '0';
    let scans = 0;
    do {
      const result = await this.redis.scan(
        cursor,
        'MATCH',
        pattern,
        'COUNT',
        100,
      );
      cursor = result[0];
      result[1].forEach((key) => keys.add(key));
      if (++scans > 100 || keys.size > 1000)
        throw new Error('Telemetry discovery limit.');
    } while (cursor !== '0');
    return [...keys];
  }
  async read(context: OrcaDatabaseContext): Promise<ReportViewDto> {
    if (context.action !== 'report_health.read')
      throw reportError(
        'REPORT_SCOPE_DENIED',
        'Integration health authority required.',
        'AUTHORIZATION',
      );
    await this.reports.authorize(context);
    const now = this.clock.now();
    const sections: ReportSectionDto[] = [];
    sections.push(...(await this.reports.integration(context)));
    const metric = (
      key: string,
      value: string | null,
      unit: ReportMetricDto['unit'],
      basis: string,
    ): ReportMetricDto => ({ key, value, unit, basis });
    sections.push({
      id: 'database',
      status: 'AVAILABLE',
      metrics: [
        metric(
          'databaseRead',
          '1',
          'count',
          'fresh_authorization_query_succeeded',
        ),
      ],
    });
    try {
      const redis = this.redis;
      if (!redis) throw new Error('Redis is not configured.');
      if (redis.status === 'wait') await redis.connect();
      const start = performance.now();
      await redis.ping();
      const latency = (performance.now() - start).toFixed(2);
      const heartbeats = await this.keys(`${WORKER_HEARTBEAT_KEY_PREFIX}*`);
      const ttls = await Promise.all(heartbeats.map((key) => redis.ttl(key)));
      const activeWorkers = ttls.filter(
        (ttl) => typeof ttl === 'number' && ttl > 0,
      ).length;
      sections.push({
        id: 'redis',
        status: 'AVAILABLE',
        metrics: [
          metric('redisLatency', latency, 'ms', 'measured_ping_round_trip'),
          metric(
            'activeWorkers',
            String(activeWorkers),
            'count',
            'unexpired_worker_heartbeat_keys',
          ),
        ],
      });
      const names = (await this.keys('bull:*:meta'))
        .map((key) => key.slice(5, -5))
        .sort();
      if (names.length > 100) throw new Error('Queue limit.');
      const queues = await Promise.all(
        names.map(async (name): Promise<ReportSectionDto> => {
          const [waiting, active, delayed, failed] = await Promise.all([
            redis.llen(`bull:${name}:wait`),
            redis.llen(`bull:${name}:active`),
            redis.zcard(`bull:${name}:delayed`),
            redis.zcard(`bull:${name}:failed`),
          ]);
          return {
            id: `queue:${name}`,
            status: 'AVAILABLE',
            metrics: [
              metric(
                'waiting',
                String(waiting),
                'count',
                'bullmq_waiting_list',
              ),
              metric('active', String(active), 'count', 'bullmq_active_list'),
              metric('delayed', String(delayed), 'count', 'bullmq_delayed_set'),
              metric(
                'failedJobs',
                String(failed),
                'count',
                'retained_failed_jobs_not_claimed_as_dedicated_dlq',
              ),
            ],
          };
        }),
      );
      sections.push(...queues);
      if (!names.length)
        sections.push({
          id: 'queues',
          status: 'UNAVAILABLE',
          metrics: [
            metric('queues', null, 'count', 'no_registered_queue_metadata'),
          ],
        });
    } catch {
      sections.push({
        id: 'queueTelemetry',
        status: 'UNAVAILABLE',
        metrics: [
          metric(
            'queueTelemetry',
            null,
            'count',
            'redis_probe_or_discovery_failed_not_zero_jobs',
          ),
        ],
      });
    }
    sections.push({
      id: 'availability',
      status: 'UNAVAILABLE',
      metrics: [
        metric(
          'platformSla',
          null,
          'percent',
          'historical_uptime_evidence_not_recorded',
        ),
      ],
    });
    return {
      schemaVersion: 1,
      kind: 'health',
      generatedAt: now.toISOString(),
      from: new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10),
      to: new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10),
      timezone: 'Asia/Ho_Chi_Minh',
      sections,
    };
  }
  async onModuleDestroy(): Promise<void> {
    this.redis?.disconnect();
  }
}
