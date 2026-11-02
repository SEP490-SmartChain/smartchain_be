import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import Redis from 'ioredis';

export interface MockShipment {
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
export interface MockCallback {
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
      if row.status ~= 'CREATED' and row.status ~= 'CANCELLED' then return 'CONFLICT' end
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
  async claim(scenario: string, now: number) {
    const key = this.key(scenario);
    const rows = (await this.redis.eval(
      `
      local ids=redis.call('ZRANGEBYSCORE',KEYS[1],'-inf',ARGV[1],'LIMIT',0,20)
      local rows={}; for _,id in ipairs(ids) do
        redis.call('ZADD',KEYS[1],ARGV[2],id)
        local raw=redis.call('HGET',KEYS[2],id); if raw then table.insert(rows,raw) end
      end; return rows`,
      2,
      `${key}:due`,
      `${key}:events`,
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
      if row.status~='DELIVERED' and row.status~='RETURNED' then
        row.status=ARGV[2];row.updatedAt=ARGV[3];redis.call('HSET',KEYS[1],ARGV[1],cjson.encode(row))
      end; return 1`,
      1,
      `${key}:shipments`,
      event.shipmentKey,
      event.status,
      event.occurredAt,
    );
  }
  async acknowledge(event: MockCallback) {
    const key = this.key(event.scenarioId);
    await this.redis.eval(
      `local raw=redis.call('HGET',KEYS[1],ARGV[1]);if not raw then return 0 end
      local current=cjson.decode(raw);if current.occurredAt~=ARGV[2] then return 0 end
      redis.call('HDEL',KEYS[1],ARGV[1]);redis.call('ZREM',KEYS[2],ARGV[1]);return 1`,
      2,
      `${key}:events`,
      `${key}:due`,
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
      if tonumber(ARGV[5])>=5 then redis.call('ZREM',KEYS[2],ARGV[1]);redis.call('HSET',KEYS[3],ARGV[1],ARGV[4])
      else redis.call('ZADD',KEYS[2],ARGV[6],ARGV[1]) end;return 1`,
      3,
      `${key}:events`,
      `${key}:due`,
      `${key}:failed`,
      event.eventId,
      event.occurredAt,
      event.attempts,
      JSON.stringify({ ...event, attempts }),
      attempts,
      Date.now() + 1000 * 2 ** attempts,
    );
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
