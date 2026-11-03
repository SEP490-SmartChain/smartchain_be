import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import {
  OperationsQueueReader,
  sanitizeOperationsJob,
  type OperationsQueueScan,
  type SanitizedQueueJob,
} from '../domain/operations-queue';

@Injectable()
export class RedisOperationsQueueReader
  extends OperationsQueueReader
  implements OnModuleDestroy
{
  private readonly redis: Redis | null;
  private readonly offsets = new Map<string, number>();
  private queueOffset = 0;
  constructor(config: ConfigService) {
    super();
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
  override async scan(): Promise<OperationsQueueScan> {
    const redis = this.redis;
    if (!redis) throw new Error('Operations queue source unavailable.');
    if (redis.status === 'wait') await redis.connect();
    const names = new Set<string>();
    let cursor = '0';
    let rounds = 0;
    do {
      const [next, keys] = await redis.scan(
        cursor,
        'MATCH',
        'bull:*:meta',
        'COUNT',
        100,
      );
      cursor = next;
      for (const key of keys)
        if (key.length <= 512) names.add(key.slice(5, -5));
      if (++rounds > 100 || names.size > 1000)
        throw new Error('Operations discovery limit reached.');
    } while (cursor !== '0');
    const all = [...names].sort();
    const queues = all
      .slice(this.queueOffset)
      .concat(all.slice(0, this.queueOffset));
    let partial = all.length > 20;
    const jobs: SanitizedQueueJob[] = [];
    let scanned = 0;
    const started = Date.now();
    for (const name of queues.slice(0, 20)) {
      if (jobs.length >= 450 || Date.now() - started > 8000) {
        partial = true;
        break;
      }
      const prefix = `bull:${name}`;
      const dlq = /(?:[.\-_])(?:dlq|dead-letter|dead)$/i.test(name);
      const sets: {
        suffix: string;
        state: SanitizedQueueJob['state'];
        list?: true;
      }[] = [
        { suffix: 'failed', state: dlq ? 'DLQ' : 'FAILED' },
        ...(dlq
          ? [
              { suffix: 'wait', state: 'DLQ' as const, list: true as const },
              { suffix: 'paused', state: 'DLQ' as const, list: true as const },
              { suffix: 'delayed', state: 'DLQ' as const },
            ]
          : []),
        { suffix: 'completed', state: 'COMPLETED' },
      ];
      for (const set of sets) {
        if (jobs.length >= 480) {
          partial = true;
          break;
        }
        const key = `${prefix}:${set.suffix}`;
        const total = set.list ? await redis.llen(key) : await redis.zcard(key);
        if (total === 0) continue;
        const offset = (this.offsets.get(key) ?? 0) % total;
        const ids = set.list
          ? await redis.lrange(key, offset, offset + 19)
          : await redis.zrange(key, String(offset), String(offset + 19));
        this.offsets.set(key, (offset + ids.length) % total);
        if (total > ids.length && set.state !== 'COMPLETED') partial = true;
        const pipeline = redis.pipeline();
        ids.forEach((id) =>
          pipeline.hmget(`${prefix}:${id}`, 'data', 'finishedOn'),
        );
        const values = await pipeline.exec();
        ids.forEach((id, index) => {
          const entry = values?.[index];
          if (entry?.[0])
            throw new Error('Operations job metadata unavailable.');
          const fields = Array.isArray(entry?.[1]) ? entry[1] : [];
          jobs.push(
            sanitizeOperationsJob(
              name,
              id,
              set.state,
              typeof fields[0] === 'string' ? fields[0] : null,
              typeof fields[1] === 'string' ? fields[1] : null,
            ),
          );
        });
      }
      scanned++;
    }
    this.queueOffset = all.length
      ? (this.queueOffset + Math.max(scanned, 1)) % all.length
      : 0;
    if (this.offsets.size > 6000) this.offsets.clear();
    return {
      status: partial ? 'PARTIAL' : 'AVAILABLE',
      queuesScanned: scanned,
      jobs,
    };
  }
  async onModuleDestroy(): Promise<void> {
    this.redis?.disconnect();
  }
}
