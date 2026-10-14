import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { dispatchFailure } from '../domain/dispatch-state';

const ACQUIRE = `
local now=tonumber(ARGV[1]);local openUntil=tonumber(redis.call('HGET',KEYS[1],'openUntil') or '0')
if openUntil>now then return {'OPEN',''} end
if openUntil>0 then
 if redis.call('SET',KEYS[2],ARGV[2],'NX','PX',ARGV[3]) then return {'HALF_OPEN',ARGV[2]} end
 return {'HALF_OPEN',''}
end
return {'CLOSED',ARGV[2]}`;
const REPORT = `
local probe=redis.call('GET',KEYS[2]); local opened=tonumber(redis.call('HGET',KEYS[1],'openUntil') or '0')
if opened>0 and probe~=ARGV[1] then return 0 end
if probe==ARGV[1] then redis.call('DEL',KEYS[2]) end
if ARGV[2]=='SUCCESS' then
 if opened>0 then redis.call('DEL',KEYS[1]) end
 return 1
end
local now=tonumber(ARGV[3]);local start=tonumber(redis.call('HGET',KEYS[1],'windowStart') or '0')
if start==0 or now-start>tonumber(ARGV[4]) then redis.call('HSET',KEYS[1],'windowStart',now,'failures',0) end
local failures=redis.call('HINCRBY',KEYS[1],'failures',1)
if opened>0 or failures>=tonumber(ARGV[5]) then redis.call('HSET',KEYS[1],'openUntil',now+tonumber(ARGV[6])) end
if tonumber(redis.call('HGET',KEYS[1],'openUntil') or '0')>0 then redis.call('PERSIST',KEYS[1])
else redis.call('PEXPIRE',KEYS[1],tonumber(ARGV[4])*3) end
return 1`;
export interface BreakerPermit {
  readonly state: 'CLOSED' | 'HALF_OPEN' | 'OPEN';
  readonly token: string;
  readonly allowed: boolean;
}
@Injectable()
export class RedisCarrierBreaker implements OnModuleDestroy {
  private readonly redis: Redis;
  private readonly threshold: number;
  private readonly windowMs: number;
  private readonly openMs: number;
  private readonly probeMs: number;
  constructor(config: ConfigService) {
    this.redis = new Redis(config.getOrThrow<string>('REDIS_URL'), {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.redis.on('error', () => undefined);
    this.threshold = this.setting(
      config,
      'DISPATCH_BREAKER_THRESHOLD',
      5,
      1,
      100,
    );
    this.windowMs = this.setting(
      config,
      'DISPATCH_BREAKER_WINDOW_MS',
      60000,
      1000,
      3600000,
    );
    this.openMs = this.setting(
      config,
      'DISPATCH_BREAKER_OPEN_MS',
      30000,
      1000,
      3600000,
    );
    this.probeMs = this.setting(
      config,
      'DISPATCH_BREAKER_PROBE_MS',
      15000,
      9000,
      60000,
    );
  }
  private setting(
    config: ConfigService,
    key: string,
    fallback: number,
    min: number,
    max: number,
  ): number {
    const value = Number(config.get(key) ?? fallback);
    if (!Number.isSafeInteger(value) || value < min || value > max)
      throw dispatchFailure('INVALID_BREAKER_CONFIGURATION');
    return value;
  }
  private keys(accountId: string, environment: string): [string, string] {
    if (
      !/^[0-9a-f-]{36}$/i.test(accountId) ||
      !['SANDBOX', 'PRODUCTION'].includes(environment)
    )
      throw dispatchFailure('INVALID_BREAKER_SCOPE');
    return [
      `dispatch:cb:{${accountId.toLowerCase()}-${environment}}:state`,
      `dispatch:cb:{${accountId.toLowerCase()}-${environment}}:probe`,
    ];
  }
  private async ready(): Promise<void> {
    if (this.redis.status === 'wait') await this.redis.connect();
    if (this.redis.status !== 'ready')
      throw dispatchFailure('BREAKER_UNAVAILABLE');
  }
  async acquire(
    accountId: string,
    environment: string,
  ): Promise<BreakerPermit> {
    try {
      await this.ready();
      const result = await this.redis.eval(
        ACQUIRE,
        2,
        ...this.keys(accountId, environment),
        Date.now(),
        randomUUID(),
        this.probeMs,
      );
      if (
        !Array.isArray(result) ||
        !['CLOSED', 'HALF_OPEN', 'OPEN'].includes(String(result[0]))
      )
        throw dispatchFailure('INVALID_BREAKER_RESPONSE');
      const state = String(result[0]) as BreakerPermit['state'];
      const token = String(result[1] ?? '');
      return { state, token, allowed: state !== 'OPEN' && token.length > 0 };
    } catch {
      throw dispatchFailure('BREAKER_UNAVAILABLE');
    }
  }
  async report(
    accountId: string,
    environment: string,
    permit: BreakerPermit,
    success: boolean,
  ): Promise<void> {
    try {
      await this.ready();
      await this.redis.eval(
        REPORT,
        2,
        ...this.keys(accountId, environment),
        permit.token,
        success ? 'SUCCESS' : 'FAILURE',
        Date.now(),
        this.windowMs,
        this.threshold,
        this.openMs,
      );
    } catch {
      throw dispatchFailure('BREAKER_UNAVAILABLE');
    }
  }
  async read(
    accountId: string,
    environment: string,
  ): Promise<{
    state: 'CLOSED' | 'HALF_OPEN' | 'OPEN';
    openUntil: string | null;
    failures: number;
  }> {
    try {
      await this.ready();
      const data = await this.redis.hgetall(
        this.keys(accountId, environment)[0],
      );
      const until = Number(data['openUntil'] ?? 0);
      return {
        state: until > Date.now() ? 'OPEN' : until > 0 ? 'HALF_OPEN' : 'CLOSED',
        openUntil: until ? new Date(until).toISOString() : null,
        failures: Number(data['failures'] ?? 0),
      };
    } catch {
      throw dispatchFailure('BREAKER_UNAVAILABLE');
    }
  }
  async onModuleDestroy(): Promise<void> {
    this.redis.disconnect();
  }
}
