import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import {
  createConnection,
  mongo as mongoDriver,
  type Connection,
} from 'mongoose';
import Redis from 'ioredis';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { WORKER_HEARTBEAT_KEY_PREFIX } from '@orca/shared';
import { ReportQueryService } from './report-query.service';
import { ReportLogService } from './report-log.service';
import { ReportHealthService } from './report-health.service';

const enabled = Boolean(process.env['REPORTS_TEST_MONGO_URL']);
function testUrl(key: string): string {
  const value = process.env[key];
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !value ||
    new URL(value).hostname !== '127.0.0.1'
  )
    throw new Error('Explicit disposable loopback source required.');
  if (
    key !== 'REPORTS_TEST_REDIS_URL' &&
    !new URL(value).pathname.endsWith('_test')
  )
    throw new Error('Test database required.');
  return value;
}
const warehouseA = '00000400-0000-0000-0000-000000000001',
  warehouseB = '00000400-0000-0000-0000-000000000002';
const admin = (
  action: OrcaDatabaseContext['action'],
): Extract<OrcaDatabaseContext, { actorScope: 'PLATFORM' }> => ({
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-0000-0000-000000000001',
  action,
});
const manager: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-0000-0000-000000000003',
  action: 'report_logs.read',
  warehouseId: warehouseA,
};
(enabled ? describe : describe.skip)(
  'SS-1029 real Mongo/Redis sources and PostgreSQL authority',
  () => {
    let app: PrismaService,
      owner: PrismaClient,
      mongo: Connection,
      redis: Redis,
      logs: ReportLogService,
      health: ReportHealthService;
    const clock = { now: () => new Date('2026-10-22T00:00:00Z') };
    beforeAll(async () => {
      app = new PrismaService({
        datasources: { db: { url: testUrl('BILLING_TEST_APP_URL') } },
      });
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('BILLING_TEST_OWNER_URL') } },
      });
      if (
        !(await owner.platformUserWarehouse.findFirst({
          where: {
            platformUserId:
              manager.actorScope === 'PLATFORM' ? manager.platformUserId : '',
            warehouseId: warehouseA,
            revokedAt: null,
          },
        }))
      )
        await owner.platformUserWarehouse.create({
          data: {
            platformUserId: '00000300-0000-0000-0000-000000000003',
            warehouseId: warehouseA,
          },
        });
      mongo = await createConnection(
        testUrl('REPORTS_TEST_MONGO_URL'),
      ).asPromise();
      redis = new Redis(testUrl('REPORTS_TEST_REDIS_URL'));
      const reports = new ReportQueryService(app, clock);
      const config = new ConfigService({
        MONGO_URL: testUrl('REPORTS_TEST_MONGO_URL'),
        REDIS_URL: testUrl('REPORTS_TEST_REDIS_URL'),
      });
      logs = new ReportLogService(config, reports, clock);
      health = new ReportHealthService(config, reports, clock);
      await mongo.collection('audit_logs').insertMany(
        [1, 2].map((index) => ({
          user_id: 'synthetic-actor',
          action: 'TARIFF_CHANGED',
          entity_type: 'tariff',
          entity_id: `synthetic-${index}`,
          before: { status: 'DRAFT', password: 'private-password' },
          after: {
            status: 'PUBLISHED',
            token: 'private-token',
            recipientPhone: '+84912345678',
          },
          created_at: clock.now(),
        })),
      );
      for (const warehouseId of [warehouseA, warehouseB])
        await logs.observe({
          actorId: '00000300-0000-0000-0000-000000000004',
          ownerScope: 'PLATFORM',
          tenantId: null,
          warehouseId,
          kind: 'SCAN',
          route: 'v1/warehouses/:warehouseId/asns/:asnId/receiving/counts',
          method: 'POST',
          outcome: 'REJECTED',
          statusCode: 409,
          durationMs: 10,
          correlationId: 'synthetic-correlation',
          createdAt: clock.now(),
        });
    });
    afterAll(async () => {
      await logs?.onModuleDestroy();
      await health?.onModuleDestroy();
      await mongo?.close();
      redis?.disconnect();
      await app?.$disconnect();
      await owner?.$disconnect();
    });
    it('paginates immutable audit without returning secret/contact snapshot fields', async () => {
      const query = { from: '2026-10-22', to: '2026-10-22', limit: 1 };
      const first = await logs.audit(admin('report_audit.read'), query);
      expect(first.items).toHaveLength(1);
      expect(first.pagination.hasNext).toBe(true);
      expect(first.items[0]?.changes).toEqual([
        { field: 'status', before: 'DRAFT', after: 'PUBLISHED' },
      ]);
      expect(JSON.stringify(first)).not.toMatch(
        /private-password|private-token|84912345678/,
      );
      const second = await logs.audit(admin('report_audit.read'), {
        ...query,
        cursor: first.pagination.nextCursor ?? undefined,
      });
      expect(second.items).toHaveLength(1);
      expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
      expect(second.pagination.hasNext).toBe(false);
    });
    it('filters Manager attempts by the authorized warehouse and blocks a forged query scope', async () => {
      const result = await logs.technical(manager, {
        warehouseId: warehouseA,
        limit: 10,
      });
      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.warehouseId).toBe(warehouseA);
      await expect(
        logs.technical(manager, { warehouseId: warehouseB, limit: 10 }),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    });
    it('distinguishes an unprovisioned audit source from an existing empty collection', async () => {
      // Both collections belong only to this runner's disposable MongoDB.
      await mongo
        .collection('audit_logs')
        .rename('audit_logs_provisioning_fixture');
      try {
        await expect(
          logs.audit(admin('report_audit.read'), { limit: 10 }),
        ).rejects.toMatchObject({ code: 'PLATFORM.REPORT_LOGS_UNAVAILABLE' });
        await mongo.createCollection('audit_logs');
        const result = await logs.audit(admin('report_audit.read'), {
          limit: 10,
        });
        expect(result.items).toEqual([]);
        expect(result.pagination.hasNext).toBe(false);
      } finally {
        await mongo
          .collection('audit_logs_provisioning_fixture')
          .rename('audit_logs', { dropTarget: true });
      }
    });
    it('does not query collection metadata when the audit search already found evidence', async () => {
      const metadata = jest.spyOn(mongoDriver.Db.prototype, 'listCollections');
      try {
        const result = await logs.audit(admin('report_audit.read'), {
          limit: 10,
        });
        expect(result.items).toHaveLength(2);
        expect(metadata).not.toHaveBeenCalled();
      } finally {
        metadata.mockRestore();
      }
    });
    it('verifies live report authority before reading MongoDB', async () => {
      await expect(
        logs.audit(
          {
            ...admin('report_audit.read'),
            platformUserId: '00000300-0000-0000-0000-000000000005',
          },
          { limit: 10 },
        ),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    });
    it('matches uppercase warehouse filters to canonical UUIDs without changing report authority', async () => {
      const warehouse = 'abcdef00-0000-4000-8000-000000000001';
      await logs.observe({
        actorId: '00000300-0000-0000-0000-000000000004',
        ownerScope: 'PLATFORM',
        tenantId: null,
        warehouseId: warehouse,
        kind: 'SCAN',
        route: 'v1/inventory/counts',
        method: 'POST',
        outcome: 'REJECTED',
        statusCode: 409,
        durationMs: 1,
        correlationId: 'synthetic-case-scope',
        createdAt: clock.now(),
      });
      const filter = warehouse.toUpperCase();
      const result = await logs.technical(
        { ...admin('report_logs.read'), warehouseId: filter },
        { warehouseId: filter, limit: 10 },
      );
      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.warehouseId).toBe(warehouse);
    });
    it('reports real queue counts, keeps failed jobs distinct from DLQ and ignores non-expiring heartbeats', async () => {
      await redis.hset('bull:report-fixture:meta', 'version', 'synthetic');
      await redis.lpush('bull:report-fixture:wait', 'a', 'b', 'c');
      await redis.zadd(
        'bull:report-fixture:failed',
        1,
        'failure-a',
        2,
        'failure-b',
      );
      await redis.set(
        `${WORKER_HEARTBEAT_KEY_PREFIX}live`,
        'synthetic',
        'EX',
        120,
      );
      await redis.set(`${WORKER_HEARTBEAT_KEY_PREFIX}invalid`, 'synthetic');
      const result = await health.read(admin('report_health.read'));
      const queue = result.sections.find(
        (row) => row.id === 'queue:report-fixture',
      );
      expect(queue?.metrics.find((row) => row.key === 'waiting')?.value).toBe(
        '3',
      );
      expect(
        queue?.metrics.find((row) => row.key === 'failedJobs')?.value,
      ).toBe('2');
      expect(
        result.sections
          .find((row) => row.id === 'redis')
          ?.metrics.find((row) => row.key === 'activeWorkers')?.value,
      ).toBe('1');
      expect(
        queue?.metrics.some((row) => row.key.toLowerCase().includes('dlq')),
      ).toBe(false);
    });
  },
);
