import { ConfigService } from '@nestjs/config';
import { createConnection, type Connection } from 'mongoose';
import Redis from 'ioredis';

import { AiInferenceLogStore } from '@orca/db';

import { AiDailyQuota } from './ai-daily-quota';
import { AiGatewayService } from './ai-gateway.service';
import type { AuthorizedPackagingImage } from './ai-gateway.types';
import { ClaudePackagingProvider } from './claude-packaging.provider';

const enabled = process.env['ORCA_DISPOSABLE_AI_DB'] === '1';
const run = enabled ? describe : describe.skip;

run('SS-1094 disposable Redis + Mongo gateway integration', () => {
  let mongo: Connection;
  let redis: Redis;
  let logs: AiInferenceLogStore;
  let quotas: AiDailyQuota[];
  let gateways: AiGatewayService[];
  function gateway(index: number) {
    const value = gateways[index];
    if (!value) throw new Error('Expected gateway test instance.');
    return value;
  }
  const http = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
  const input: AuthorizedPackagingImage = {
    actorOwnerRef: '0198f495-4f8d-7c30-a86d-9217e1301b30',
    tenantId: '0198f495-4f8d-7c30-a86d-9217e1301b31',
    warehouseId: '0198f495-4f8d-7c30-a86d-9217e1301b32',
    sourceRefId: '0198f495-4f8d-7c30-a86d-9217e1301b33',
    sourceVersion: '2026-10-20T01:00:00.000Z',
    mediaType: 'image/png',
    bytes: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
      'base64',
    ),
  };

  beforeAll(async () => {
    const mongoUrl = process.env['AI_TEST_MONGO_URL'];
    const redisUrl = process.env['AI_TEST_REDIS_URL'];
    if (
      !mongoUrl ||
      !redisUrl ||
      new URL(mongoUrl).hostname !== '127.0.0.1' ||
      new URL(mongoUrl).pathname !== '/orca_ai_test' ||
      new URL(redisUrl).hostname !== '127.0.0.1' ||
      new URL(redisUrl).pathname !== '/15'
    ) {
      throw new Error(
        'Only dedicated loopback disposable AI databases are allowed.',
      );
    }
    const config = new ConfigService({
      AI_ENABLED: true,
      AI_MODEL: 'claude-test-pinned',
      ANTHROPIC_API_KEY: 'synthetic-test-key',
      AI_DAILY_REQUEST_LIMIT: 5,
      REDIS_URL: redisUrl,
      MONGO_URL: mongoUrl,
    });
    mongo = await createConnection(mongoUrl).asPromise();
    redis = new Redis(redisUrl);
    logs = new AiInferenceLogStore(config);
    quotas = [new AiDailyQuota(config), new AiDailyQuota(config)];
    gateways = quotas.map(
      (quota) =>
        new AiGatewayService(
          config,
          quota,
          logs,
          new ClaudePackagingProvider(config, http),
        ),
    );
  });
  beforeEach(async () => {
    await mongo.dropDatabase();
    await redis.flushdb();
    http.mockReset();
    // Recreate the lazy logger so its indexes are initialized on the fresh collection.
    await logs.onModuleDestroy();
    const config = new ConfigService({
      MONGO_URL: process.env['AI_TEST_MONGO_URL'],
    });
    logs = new AiInferenceLogStore(config);
    gateways = quotas.map(
      (quota) =>
        new AiGatewayService(
          new ConfigService({
            AI_ENABLED: true,
            AI_MODEL: 'claude-test-pinned',
          }),
          quota,
          logs,
          new ClaudePackagingProvider(
            new ConfigService({
              AI_MODEL: 'claude-test-pinned',
              ANTHROPIC_API_KEY: 'synthetic-test-key',
            }),
            http,
          ),
        ),
    );
    http.mockImplementation(async () =>
      Response.json({
        type: 'message',
        role: 'assistant',
        model: 'claude-test-pinned',
        stop_reason: 'end_turn',
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              lotText: 'SYNTHETIC-LOT',
              expiryText: '02/03/27',
              confidence: 0.8,
            }),
          },
        ],
        usage: { input_tokens: 120, output_tokens: 40 },
      }),
    );
  });
  afterAll(async () => {
    await logs?.onModuleDestroy();
    await Promise.all(quotas?.map((quota) => quota.onModuleDestroy()) ?? []);
    redis?.disconnect();
    await mongo?.close();
  });

  it('caps concurrent requests across replicas, records both phases and resets at UTC midnight', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        gateway(index % 2).readPackaging(input),
      ),
    );
    expect(
      results.filter((result) => result.status === 'PENDING'),
    ).toHaveLength(5);
    expect(
      results.filter((result) => result.status === 'QUOTA_EXCEEDED'),
    ).toHaveLength(15);
    expect(http).toHaveBeenCalledTimes(5);
    const records = await mongo
      .collection('ai_inference_logs')
      .find({})
      .toArray();
    expect(records).toHaveLength(10);
    expect(
      records.filter((record) => record['phase'] === 'STARTED'),
    ).toHaveLength(5);
    expect(
      records.filter((record) => record['phase'] === 'FINISHED'),
    ).toHaveLength(5);
    expect(JSON.stringify(records)).not.toContain('SYNTHETIC-LOT');
    expect(JSON.stringify(records)).not.toContain(
      Buffer.from(input.bytes).toString('base64'),
    );
    const [seconds] = await redis.time();
    const now = Number(seconds);
    const day = Math.floor(now / 86400);
    const key = `orca:ai:requests:utc:${day}`;
    expect(await redis.get(key)).toBe('5');
    expect(await redis.ttl(key)).toBeGreaterThan(0);
    expect(
      Math.abs((await redis.ttl(key)) - ((day + 1) * 86400 - now)),
    ).toBeLessThanOrEqual(2);
    // An expired previous-day bucket does not affect a fresh current-day bucket.
    await redis.del(key);
    await redis.set(`orca:ai:requests:utc:${day - 1}`, '5');
    expect((await gateway(0).readPackaging(input)).status).toBe('PENDING');
  });

  it('does not refund failed provider attempts or expose their bodies', async () => {
    http.mockImplementation(
      async () => new Response('private upstream data', { status: 503 }),
    );
    for (let index = 0; index < 5; index++)
      expect(await gateway(0).readPackaging(input)).toEqual({
        status: 'UNAVAILABLE',
        manualEntryAvailable: true,
      });
    expect((await gateway(1).readPackaging(input)).status).toBe(
      'QUOTA_EXCEEDED',
    );
    expect(http).toHaveBeenCalledTimes(5);
    const records = await mongo
      .collection('ai_inference_logs')
      .find({ phase: 'FINISHED' })
      .toArray();
    expect(records).toHaveLength(5);
    expect(
      records.every((record) => record['outcome'] === 'PROVIDER_UNAVAILABLE'),
    ).toBe(true);
    expect(JSON.stringify(records)).not.toContain('private upstream');
  });

  it('keeps one immutable terminal record per inference', async () => {
    await gateway(0).readPackaging(input);
    const record = await mongo
      .collection('ai_inference_logs')
      .findOne({ phase: 'FINISHED' });
    expect(record).not.toBeNull();
    if (!record) throw new Error('Expected terminal inference record.');
    const { _id, ...metadata } = record;
    expect(_id).toBeDefined();
    await expect(
      mongo.collection('ai_inference_logs').insertOne(metadata),
    ).rejects.toMatchObject({ code: 11000 });
  });
});
