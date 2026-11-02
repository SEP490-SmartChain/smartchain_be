import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { WebhookReportService } from './webhook-report.service';
import { WebhookReportQueryDto } from '../dto/webhook-report.dto';
const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  !!process.env['BILLING_TEST_APP_URL'];
const seller = '00000100-0000-0000-0000-000000000001',
  whA = '00000400-0000-0000-0000-000000000001',
  whB = '00000400-0000-0000-0000-000000000002';
function context(role: 'admin' | 'ops' | 'staff'): OrcaDatabaseContext {
  return {
    actorScope: 'PLATFORM',
    platformUserId: `00000300-0000-0000-0000-00000000000${role === 'admin' ? 1 : role === 'ops' ? 2 : 4}`,
    action: 'report_health.read',
  };
}
(enabled ? describe : describe.skip)(
  'Webhook delivery reports enforce live PostgreSQL scope',
  () => {
    let owner: PrismaClient, app: PrismaService, reports: WebhookReportService;
    const ids: string[] = [];
    beforeAll(async () => {
      for (const key of ['BILLING_TEST_APP_URL', 'BILLING_TEST_OWNER_URL']) {
        const u = new URL(process.env[key] ?? '');
        if (u.hostname !== '127.0.0.1' || !u.pathname.endsWith('_test'))
          throw new Error('Disposable loopback source required.');
      }
      owner = new PrismaClient({
        datasources: { db: { url: process.env['BILLING_TEST_OWNER_URL'] } },
      });
      app = new PrismaService({
        datasources: { db: { url: process.env['BILLING_TEST_APP_URL'] } },
      });
      reports = new WebhookReportService(app, {
        now: () => new Date('2026-10-28'),
      });
      if (
        !(await owner.platformUserWarehouse.findFirst({
          where: {
            platformUserId: '00000300-0000-0000-0000-000000000002',
            warehouseId: whA,
            revokedAt: null,
          },
        }))
      )
        await owner.platformUserWarehouse.create({
          data: {
            platformUserId: '00000300-0000-0000-0000-000000000002',
            warehouseId: whA,
          },
        });
      const endpoint = await owner.webhookEndpoint.create({
        data: {
          id: randomUUID(),
          tenantId: seller,
          url: 'https://private.example.test/webhook',
          secret: 'never-expose',
          eventTypes: ['synthetic.delivery'],
        },
      });
      for (const warehouseId of [whA, whA, whB]) {
        const event = await owner.outboxEvent.create({
          data: {
            id: randomUUID(),
            tenantId: seller,
            warehouseId,
            ownerScope: 'TENANT',
            aggregateType: 'inventory',
            aggregateId: randomUUID(),
            type: 'synthetic.delivery',
            payload: { secret: 'never-expose' },
            createdAt: new Date('2026-10-27T01:00:00Z'),
          },
        });
        const d = await owner.webhookDelivery.create({
          data: {
            id: randomUUID(),
            tenantId: seller,
            endpointId: endpoint.id,
            eventId: event.id,
            status: warehouseId === whA ? 'FAILED' : 'DELIVERED',
            attempts: 2,
            responseCode: 500,
            lastError: 'private response',
            createdAt: new Date('2026-10-27T01:00:00Z'),
          },
        });
        ids.push(d.id);
      }
    });
    afterAll(async () => {
      await app?.$disconnect();
      await owner?.$disconnect();
    });
    const query = () =>
      Object.assign(new WebhookReportQueryDto(), {
        from: '2026-10-27',
        to: '2026-10-27',
      });
    it('counts visible delivery statuses and never selects payload, endpoint URL, secret or errors', async () => {
      const page = await reports.list(context('ops'), query());
      expect(page.items.filter((r) => ids.includes(r.id))).toHaveLength(2);
      for (const row of page.items) {
        expect(Object.keys(row).sort()).toEqual(
          [
            'id',
            'eventId',
            'endpointId',
            'status',
            'attempts',
            'responseCode',
            'nextAttemptAt',
            'createdAt',
          ].sort(),
        );
      }
      const totals = await reports.summary(context('ops'), query());
      expect(BigInt(totals.counts['FAILED'] ?? '0')).toBeGreaterThanOrEqual(2n);
      const all = await reports.list(context('admin'), query());
      expect(all.items.filter((r) => ids.includes(r.id))).toHaveLength(3);
    });
    it('foreign warehouse filters reveal no delivery or count; supports status and stable paging', async () => {
      expect(
        (
          await reports.list(
            context('ops'),
            Object.assign(query(), { warehouseId: whB }),
          )
        ).items,
      ).toHaveLength(0);
      expect(
        (
          await reports.summary(
            context('ops'),
            Object.assign(query(), { warehouseId: whB }),
          )
        ).total,
      ).toBe('0');
      const first = await reports.list(
        context('admin'),
        Object.assign(query(), {
          warehouseId: whA,
          status: 'FAILED',
          limit: 1,
        }),
      );
      expect(first.pagination.hasNext).toBe(true);
      const second = await reports.list(
        context('admin'),
        Object.assign(query(), {
          warehouseId: whA,
          status: 'FAILED',
          limit: 1,
          cursor: first.pagination.nextCursor,
        }),
      );
      expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    });
    it('rejects Staff, seller and wrong action', async () => {
      await expect(
        reports.list(context('staff'), query()),
      ).rejects.toMatchObject({ code: 'PLATFORM.REPORT_SCOPE_DENIED' });
      await expect(
        reports.list(
          {
            actorScope: 'TENANT',
            tenantId: seller,
            sellerUserId: '00000200-0000-0000-0000-000000000001',
            action: 'report_health.read',
          },
          query(),
        ),
      ).rejects.toMatchObject({ code: 'PLATFORM.REPORT_SCOPE_DENIED' });
      await expect(
        reports.list(
          { ...context('admin'), action: 'report_audit.read' },
          query(),
        ),
      ).rejects.toMatchObject({ code: 'PLATFORM.REPORT_SCOPE_DENIED' });
    });
  },
);
