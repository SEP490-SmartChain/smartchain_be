import type { MockProfileDto } from './mock3pl.dto';
import type { MockEventMetadata, MockScenarioCode } from './mock-scenarios';
import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import Redis from 'ioredis';

export interface MockShipment {
  tariff?: Pick<
    MockProfileDto,
    | 'includedWeightG'
    | 'weightStepG'
    | 'additionalWeightFeeVnd'
    | 'addressChangeFeeVnd'
  >;
  volumetricWeightG?: number;
  paused?: boolean;
  scenarioCode?: MockScenarioCode;
  weightGram?: number;
  chargeableWeightG?: number;
  settlementShippingFeeVnd?: string;
  codCollectedVnd?: string;
  latestEvent?: MockEventMetadata;

  carrierCode: string;
  scenarioId: string;
  accountRef: string;
  packageRef: string;
  waybill: string;
  fingerprint: string;
  codVnd: string;
  returnFeeVnd: string;
  shippingFeeVnd: string;
  createdAt: string;
  updatedAt?: string;
  status: string;
}
export interface MockCallback extends MockEventMetadata {
  manual?: boolean;
  commandFingerprint?: string;
  version?: 2;
  settlementShippingFeeVnd?: string;
  codCollectedVnd?: string;
  eventId: string;
  shipmentKey: string;
  scenarioId: string;
  carrierCode: string;
  packageRef: string;
  waybill: string;
  status: string;
  occurredAt: string;
  attempts: number;
}

@Injectable()
export class Mock3plStore implements OnModuleInit, OnModuleDestroy {
  private readonly redis: Redis;
  constructor() {
    const url = process.env['MOCK_REDIS_URL'];
    if (!url)
      throw new Error(
        'MOCK_REDIS_URL is required; mock data must use an isolated Redis namespace.',
      );
    this.redis = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
  }
  async onModuleInit() {
    await this.redis.connect();
  }
  async onModuleDestroy() {
    this.redis.disconnect();
  }
  key(scenario: string) {
    return `mock3pl:v1:{${scenario}}`;
  }
  shipmentKey(carrier: string, account: string, ref: string) {
    return `${carrier}:${account}:${ref}`;
  }
  async profile(scenario: string, carrier: string) {
    return this.redis.hget(`${this.key(scenario)}:profiles`, carrier);
  }
  async setProfile(scenario: string, carrier: string, json: string) {
    return this.redis.hset(`${this.key(scenario)}:profiles`, carrier, json);
  }
  async sequence(scenario: string, carrier: string, operation: string) {
    return this.redis.hincrby(
      `${this.key(scenario)}:counters`,
      `${carrier}:${operation}`,
      1,
    );
  }
  async counters(scenario: string) {
    return this.redis.hgetall(`${this.key(scenario)}:counters`);
  }
  async lookup(scenario: string, key: string): Promise<MockShipment | null> {
    const raw = await this.redis.hget(`${this.key(scenario)}:shipments`, key);
    return raw ? (JSON.parse(raw) as MockShipment) : null;
  }
  async create(
    record: MockShipment,
    events: MockCallback[],
  ): Promise<{ record: MockShipment; created: boolean }> {
    const key = this.key(record.scenarioId);
    const result = (await this.redis.eval(
      `
      local existing=redis.call('HGET',KEYS[1],ARGV[1])
      if existing then return {existing,0} end
      redis.call('HSET',KEYS[1],ARGV[1],ARGV[2])
      local events=cjson.decode(ARGV[3])
      for _,event in ipairs(events) do
        redis.call('HSET',KEYS[2],event.eventId,cjson.encode(event))
        redis.call('ZADD',KEYS[3],event.due,event.eventId)
      end
      redis.call('SADD',KEYS[4],ARGV[4])
      redis.call('HSET',KEYS[5],ARGV[5],ARGV[2])
      return {ARGV[2],1}`,
      5,
      `${key}:shipments`,
      `${key}:events`,
      `${key}:due`,
      'mock3pl:v1:scenarios',
      `${key}:labels`,
      this.shipmentKey(
        record.carrierCode,
        record.accountRef,
        record.packageRef,
      ),
      JSON.stringify(record),
      JSON.stringify(
        events.map((e) => ({ ...e, due: Date.parse(e.occurredAt) })),
      ),
      record.scenarioId,
      record.waybill,
    )) as [string, number];
    return {
      record: JSON.parse(result[0]) as MockShipment,
      created: result[1] === 1,
    };
  }
  async cancel(scenario: string, key: string) {
    const raw = (await this.redis.eval(
      `
      local raw=redis.call('HGET',KEYS[1],ARGV[1]); if not raw then return '' end
      local row=cjson.decode(raw)
      if row.status ~= 'CREATED' and row.status ~= 'LABEL_CREATED' and row.status ~= 'CANCELLED' then return 'CONFLICT' end
      row.status='CANCELLED'; raw=cjson.encode(row); redis.call('HSET',KEYS[1],ARGV[1],raw); return raw`,
      1,
      `${this.key(scenario)}:shipments`,
      key,
    )) as string;
    if (raw === 'CONFLICT') return 'CONFLICT';
    return raw ? (JSON.parse(raw) as MockShipment) : null;
  }
  async label(scenario: string, waybill: string) {
    return this.redis.hget(`${this.key(scenario)}:labels`, waybill);
  }
  async scenarios() {
    return this.redis.smembers('mock3pl:v1:scenarios');
  }
  async claim(scenario: string, now: number, manualOnly = false) {
    const key = this.key(scenario);
    const rows = (await this.redis.eval(
      `
      local ids=redis.call('ZRANGEBYSCORE',KEYS[1],'-inf',ARGV[1],'LIMIT',0,1000)
      local rows={}; for _,id in ipairs(ids) do
        local raw=redis.call('HGET',KEYS[2],id)
        if raw then
          local event=cjson.decode(raw);local shipment=redis.call('HGET',KEYS[3],event.shipmentKey)
          local paused=shipment and cjson.decode(shipment).paused
          if event.manual or not paused then
            redis.call('ZADD',KEYS[1],ARGV[2],id);table.insert(rows,raw)
            if #rows>=20 then break end
          end
        end
      end; return rows`,
      3,
      `${key}:${manualOnly ? 'manual-due' : 'due'}`,
      `${key}:events`,
      `${key}:shipments`,
      now,
      now + 30000,
    )) as string[];
    return rows.map((raw) => JSON.parse(raw) as MockCallback);
  }
  async advance(event: MockCallback) {
    const key = this.key(event.scenarioId);
    return this.redis.eval(
      `
      local raw=redis.call('HGET',KEYS[1],ARGV[1]); if not raw then return 0 end
      local row=cjson.decode(raw)
      if row.status=='CANCELLED' then return 0 end
      if (not row.updatedAt or ARGV[3]>=row.updatedAt) and ((row.status~='DELIVERED' and row.status~='RETURNED') or row.status==ARGV[2]) then
        row.status=ARGV[2];row.updatedAt=ARGV[3]
        local event=cjson.decode(ARGV[4]);row.latestEvent={eventCode=event.eventCode,reasonCode=event.reasonCode,hub=event.hub,courier=event.courier,attempt=event.attempt,weightGram=event.weightGram}
        if event.weightGram then row.weightGram=event.weightGram;row.chargeableWeightG=math.max(event.weightGram,row.volumetricWeightG or 1) end
        if event.settlementShippingFeeVnd then row.settlementShippingFeeVnd=event.settlementShippingFeeVnd end
        if event.codCollectedVnd then row.codCollectedVnd=event.codCollectedVnd end
        redis.call('HSET',KEYS[1],ARGV[1],cjson.encode(row))
      end; return 1`,
      1,
      `${key}:shipments`,
      event.shipmentKey,
      event.status,
      event.occurredAt,
      JSON.stringify(event),
    );
  }
  async acknowledge(event: MockCallback) {
    const key = this.key(event.scenarioId);
    await this.redis.eval(
      `local raw=redis.call('HGET',KEYS[1],ARGV[1]);if not raw then return 0 end
      local current=cjson.decode(raw);if current.occurredAt~=ARGV[2] then return 0 end
      redis.call('HDEL',KEYS[1],ARGV[1]);redis.call('ZREM',KEYS[2],ARGV[1]);redis.call('ZREM',KEYS[3],ARGV[1]);return 1`,
      3,
      `${key}:events`,
      `${key}:due`,
      `${key}:manual-due`,
      event.eventId,
      event.occurredAt,
    );
  }
  async retry(event: MockCallback) {
    const key = this.key(event.scenarioId);
    const attempts = event.attempts + 1;
    await this.redis.eval(
      `local raw=redis.call('HGET',KEYS[1],ARGV[1]);if not raw then return 0 end
      local current=cjson.decode(raw)
      if current.occurredAt~=ARGV[2] or current.attempts~=tonumber(ARGV[3]) then return 0 end
      redis.call('HSET',KEYS[1],ARGV[1],ARGV[4])
      if tonumber(ARGV[5])>=5 then redis.call('ZREM',KEYS[2],ARGV[1]);redis.call('ZREM',KEYS[4],ARGV[1]);redis.call('HSET',KEYS[3],ARGV[1],ARGV[4])
      else redis.call('ZADD',KEYS[2],ARGV[6],ARGV[1]);if current.manual then redis.call('ZADD',KEYS[4],ARGV[6],ARGV[1]) end end;return 1`,
      4,
      `${key}:events`,
      `${key}:due`,
      `${key}:failed`,
      `${key}:manual-due`,
      event.eventId,
      event.occurredAt,
      event.attempts,
      JSON.stringify({ ...event, attempts }),
      attempts,
      Date.now() + 1000 * 2 ** attempts,
    );
  }
  async findByWaybill(
    scenario: string,
    waybill: string,
  ): Promise<MockShipment | null> {
    const raw = await this.label(scenario, waybill);
    if (!raw) return null;
    const source = JSON.parse(raw) as MockShipment;
    return this.lookup(
      scenario,
      this.shipmentKey(
        source.carrierCode,
        source.accountRef,
        source.packageRef,
      ),
    );
  }
  async command(
    scenario: string,
    eventId: string,
  ): Promise<MockCallback | null> {
    const raw = await this.redis.hget(
      `${this.key(scenario)}:commands`,
      eventId,
    );
    return raw ? (JSON.parse(raw) as MockCallback) : null;
  }
  async pause(
    scenario: string,
    shipmentKey: string,
    paused: boolean,
  ): Promise<boolean> {
    return (
      Number(
        await this.redis.eval(
          `local raw=redis.call('HGET',KEYS[1],ARGV[1]);if not raw then return 0 end
      local row=cjson.decode(raw);row.paused=ARGV[2]=='1';redis.call('HSET',KEYS[1],ARGV[1],cjson.encode(row));return 1`,
          1,
          `${this.key(scenario)}:shipments`,
          shipmentKey,
          paused ? '1' : '0',
        ),
      ) === 1
    );
  }
  /** State, manual command evidence and callback enqueue commit together. Retry cannot repeat an effect. */
  async queueCommand(
    event: MockCallback,
    expectedStatus: string,
    expectedUpdatedAt: string,
  ): Promise<MockCallback | 'STALE' | 'CONFLICT'> {
    const base = this.key(event.scenarioId);
    const raw = String(
      await this.redis.eval(
        `
      local existing=redis.call('HGET',KEYS[1],ARGV[1])
      if existing then
        if cjson.decode(existing).commandFingerprint~=ARGV[5] then return 'CONFLICT' end
        return existing
      end
      local raw=redis.call('HGET',KEYS[2],ARGV[2]);if not raw then return 'STALE' end
      local row=cjson.decode(raw);if row.status~=ARGV[4] or (row.updatedAt or row.createdAt)~=ARGV[6] then return 'STALE' end
      local event=cjson.decode(ARGV[3])
      local pending=redis.call('HGETALL',KEYS[3])
      for i=1,#pending,2 do local old=cjson.decode(pending[i+1]);if old.shipmentKey==ARGV[2] and not old.manual then
        redis.call('HDEL',KEYS[3],pending[i]);redis.call('ZREM',KEYS[4],pending[i]) end end
      row.status=event.status;row.updatedAt=event.occurredAt;row.paused=true
      row.latestEvent={eventCode=event.eventCode,reasonCode=event.reasonCode,hub=event.hub,courier=event.courier,attempt=event.attempt,weightGram=event.weightGram}
      if event.weightGram then row.weightGram=event.weightGram;row.chargeableWeightG=math.max(event.weightGram,row.volumetricWeightG or 1) end
      if event.settlementShippingFeeVnd then row.settlementShippingFeeVnd=event.settlementShippingFeeVnd end
      if event.codCollectedVnd then row.codCollectedVnd=event.codCollectedVnd end
      redis.call('HSET',KEYS[2],ARGV[2],cjson.encode(row))
      redis.call('HSET',KEYS[1],ARGV[1],ARGV[3]);redis.call('HSET',KEYS[3],ARGV[1],ARGV[3])
      redis.call('ZADD',KEYS[4],0,ARGV[1]);redis.call('ZADD',KEYS[5],0,ARGV[1]);return ARGV[3]`,
        5,
        `${base}:commands`,
        `${base}:shipments`,
        `${base}:events`,
        `${base}:due`,
        `${base}:manual-due`,
        event.eventId,
        event.shipmentKey,
        JSON.stringify(event),
        expectedStatus,
        event.commandFingerprint ?? '',
        expectedUpdatedAt,
      ),
    );
    return raw === 'STALE' || raw === 'CONFLICT'
      ? raw
      : (JSON.parse(raw) as MockCallback);
  }
  async all(scenario: string) {
    return (await this.redis.hvals(`${this.key(scenario)}:shipments`)).map(
      (r) => JSON.parse(r) as MockShipment,
    );
  }
  async reset(scenario: string) {
    const base = this.key(scenario);
    await this.redis
      .multi()
      .del(
        ...[
          'commands',
          'manual-due',
          'profiles',
          'counters',
          'shipments',
          'labels',
          'events',
          'due',
          'failed',
        ].map((s) => `${base}:${s}`),
      )
      .srem('mock3pl:v1:scenarios', scenario)
      .exec();
  }
}
