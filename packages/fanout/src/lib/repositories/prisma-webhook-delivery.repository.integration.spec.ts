import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { PrismaClient } from '@prisma/client';
import { PrismaService, publishOutboxEvent } from '@smartchain/db';
import { Queue, Worker } from 'bullmq';
import { PrismaWebhookDeliveryRepository } from './prisma-webhook-delivery.repository';
import {
  FANOUT_SYSTEM_JOB,
  WEBHOOK_DELIVERY_QUEUE,
  WebhookDeliveryConfig,
} from '../config/webhook-delivery.config';
import { FanoutService } from '../services/fanout.service';
import { WebhookDeliveryProcessor } from '../services/webhook-delivery.processor';
import { WebhookDeliveryTransport } from '../adapters/webhook-delivery.transport';
import { encryptSecret } from '../webhooks/webhook-secret-crypto';
import { signWebhookBody } from '../webhooks/webhook-hmac';
import type { WebhookDeliveryJob } from './webhook-delivery.repository';

jest.setTimeout(30000);
const ownerUrl = process.env['AUTH_TEST_OWNER_URL'];
const appUrl = process.env['AUTH_TEST_APP_URL'];
const workerUrl = process.env['AUTH_TEST_WORKER_URL'];
const integration = ownerUrl && appUrl && workerUrl ? describe : describe.skip;
integration('Fanout with real PostgreSQL / Redis', () => {
  const tenantId = randomUUID(),
    otherTenantId = randomUUID(),
    warehouseId = randomUUID(),
    adminId = randomUUID();
  let owner: PrismaClient, api: PrismaService, db: PrismaService;
  let repository: PrismaWebhookDeliveryRepository;
  let endpointId: string, eventId: string;
  const oldKey = process.env['CREDENTIAL_ENCRYPTION_KEY'];
  const config = new WebhookDeliveryConfig();
  const payload = () => ({
    shipmentId: randomUUID(),
    fulfillmentOrderId: randomUUID(),
    orderId: randomUUID(),
    carrierCode: 'GHN',
    externalEventId: randomUUID(),
    eventTime: '2026-10-07T00:00:00Z',
    previousStatus: 'PICKED_UP',
    status: 'IN_TRANSIT',
    correlationId: randomUUID(),
  });
  async function event(type = 'shipment.status_changed', seller = tenantId) {
    const id = randomUUID();
    await owner.outboxEvent.create({
      data: {
        id,
        tenantId: seller,
        warehouseId,
        ownerScope: 'TENANT',
        aggregateType: 'shipment',
        aggregateId: randomUUID(),
        type,
        schemaVersion: 1,
        // These fixtures are immediately due; do not depend on host/DB clock skew.
        availableAt: new Date(0),
        payload: {
          eventId: id,
          eventType: type,
          schemaVersion: 1,
          occurredAt: '2026-10-07T00:00:00Z',
          recordedAt: '2026-10-07T00:00:00Z',
          ownerScope: 'TENANT',
          tenantId: seller,
          warehouseId,
          payload: payload(),
        },
      },
    });
    return id;
  }
  beforeAll(async () => {
    for (const value of [ownerUrl, appUrl, workerUrl])
      if (!new URL(value!).pathname.endsWith('_test'))
        throw new Error('Dedicated *_test database required');
    process.env['CREDENTIAL_ENCRYPTION_KEY'] = randomBytes(32).toString('hex');
    owner = new PrismaClient({ datasourceUrl: ownerUrl });
    api = new PrismaService({ datasourceUrl: appUrl });
    db = new PrismaService({ datasourceUrl: workerUrl });
    repository = new PrismaWebhookDeliveryRepository(db, config);
    for (const code of ['PICKED_UP', 'IN_TRANSIT'])
      await owner.standardShipmentStatus.upsert({
        where: { code },
        update: {},
        create: { code, name: code },
      });
    await owner.tenant.createMany({
      data: [tenantId, otherTenantId].map((id) => ({
        id,
        name: 'Fanout test',
        slug: `fanout-${id}`,
      })),
    });
    await owner.warehouse.create({
      data: {
        id: warehouseId,
        tenantId: null,
        ownershipScope: 'PLATFORM',
        code: `F-${warehouseId}`,
        name: 'Fanout test warehouse',
        address: 'Test',
        provinceCode: '01',
        wardCode: '001',
        latitude: 0,
        longitude: 0,
        dailyCapacity: 100,
      },
    });
    const role = await owner.role.upsert({
      where: { code: 'OPS_DISPATCHER' },
      create: { code: 'OPS_DISPATCHER', name: 'Ops' },
      update: {},
    });
    await owner.platformUser.create({
      data: {
        id: adminId,
        email: `${adminId}@example.test`,
        fullName: 'Test Admin',
        passwordHash: 'test-only',
      },
    });
    await owner.platformUserRole.create({
      data: { platformUserId: adminId, roleId: role.id },
    });
    await owner.platformUserWarehouse.create({
      data: { platformUserId: adminId, warehouseId },
    });
    const endpoint = await owner.webhookEndpoint.create({
      data: {
        tenantId,
        url: 'https://receiver.example.test/hook',
        secret: encryptSecret('test-secret'),
        eventTypes: ['shipment.status_changed', 'shipment.returned'],
      },
    });
    endpointId = endpoint.id;
  });
  beforeEach(async () => {
    await owner.webhookDelivery.deleteMany({
      where: { tenantId: { in: [tenantId, otherTenantId] } },
    });
    await owner.outboxEvent.deleteMany({
      where: { tenantId: { in: [tenantId, otherTenantId] } },
    });
    await owner.webhookEndpoint.update({
      where: { id: endpointId },
      data: { isActive: true, deletedAt: null, status: 'UNVERIFIED' },
    });
    eventId = await event();
  });
  afterAll(async () => {
    if (owner) {
      await owner.webhookDelivery.deleteMany({
        where: { tenantId: { in: [tenantId, otherTenantId] } },
      });
      await owner.webhookEndpoint.deleteMany({
        where: { tenantId: { in: [tenantId, otherTenantId] } },
      });
      await owner.outboxEvent.deleteMany({
        where: { tenantId: { in: [tenantId, otherTenantId] } },
      });
      await owner.platformUserWarehouse.deleteMany({
        where: { platformUserId: adminId },
      });
      await owner.platformUserRole.deleteMany({
        where: { platformUserId: adminId },
      });
      await owner.platformUser.deleteMany({ where: { id: adminId } });
      await owner.warehouse.deleteMany({ where: { id: warehouseId } });
      await owner.tenant.deleteMany({
        where: { id: { in: [tenantId, otherTenantId] } },
      });
      await Promise.all([
        owner.$disconnect(),
        api.$disconnect(),
        db.$disconnect(),
      ]);
    }
    if (oldKey === undefined) delete process.env['CREDENTIAL_ENCRYPTION_KEY'];
    else process.env['CREDENTIAL_ENCRYPTION_KEY'] = oldKey;
  });
  it('claims shipment topics only and excludes API or unknown SYSTEM jobs', async () => {
    const unrelated = await event('iam.staff_invited');
    const claimed = await repository.claim(50);
    expect(claimed.map((row) => row.id)).toContain(eventId);
    expect(claimed.map((row) => row.id)).not.toContain(unrelated);
    expect(await repository.claim(50)).toEqual([]);
    expect(
      await api.withSystemJobContext(FANOUT_SYSTEM_JOB, 'outbox.read', (tx) =>
        tx.outboxEvent.count(),
      ),
    ).toBe(0);
    expect(
      await db.withSystemJobContext('unknown_job', 'outbox.read', (tx) =>
        tx.outboxEvent.count(),
      ),
    ).toBe(0);
  });
  it('marks exhausted outbox leases failed and never claims them again', async () => {
    await owner.outboxEvent.update({
      where: { id: eventId },
      data: { attempts: config.outboxMaxAttempts, availableAt: new Date(0) },
    });
    expect(await repository.claim(50)).toEqual([]);
    expect(
      await owner.outboxEvent.findUniqueOrThrow({ where: { id: eventId } }),
    ).toMatchObject({
      status: 'FAILED',
      attempts: config.outboxMaxAttempts,
      lastError: 'FANOUT.SCHEDULING_EXHAUSTED',
    });
    expect(await repository.claim(50)).toEqual([]);
  });
  it('fails the last scheduling attempt while protecting a newer lease from stale release', async () => {
    await owner.outboxEvent.update({
      where: { id: eventId },
      data: { attempts: config.outboxMaxAttempts - 1 },
    });
    const [claim] = await repository.claim(50);
    if (!claim) throw new Error('Claim missing');
    const newerLease = new Date(claim.availableAt.getTime() + 1000);
    await owner.outboxEvent.update({
      where: { id: eventId },
      data: { availableAt: newerLease },
    });
    await repository.release(claim);
    expect(
      (await owner.outboxEvent.findUniqueOrThrow({ where: { id: eventId } }))
        .status,
    ).toBe('PENDING');
    await repository.release({ ...claim, availableAt: newerLease });
    expect(
      (await owner.outboxEvent.findUniqueOrThrow({ where: { id: eventId } }))
        .status,
    ).toBe('FAILED');
  });
  it('rejects unknown status before delivery creation and stops permanent retries', async () => {
    const [claim] = await repository.claim(50);
    if (!claim) throw new Error('Claim missing');
    const source = await owner.outboxEvent.findUniqueOrThrow({
      where: { id: eventId },
    });
    const body = source.payload as Record<string, unknown>;
    await owner.outboxEvent.update({
      where: { id: eventId },
      data: {
        payload: {
          ...body,
          payload: { ...payload(), status: 'UNREGISTERED_STATUS' },
        },
      },
    });
    await expect(repository.materialize(claim)).rejects.toMatchObject({
      code: 'FANOUT.UNKNOWN_STATUS',
    });
    expect(await owner.webhookDelivery.count({ where: { eventId } })).toBe(0);
    await repository.release(claim, true);
    expect(
      (await owner.outboxEvent.findUniqueOrThrow({ where: { id: eventId } }))
        .status,
    ).toBe('FAILED');
  });
  it('serializes concurrent claims and materializes one delivery per endpoint/event', async () => {
    const claims = (
      await Promise.all([repository.claim(50), repository.claim(50)])
    ).flat();
    expect(claims.filter((row) => row.id === eventId)).toHaveLength(1);
    const claimed = claims.find((row) => row.id === eventId);
    if (!claimed) throw new Error('Claimed missing');
    await Promise.all([
      repository.materialize(claimed),
      repository.materialize(claimed),
    ]);
    expect(await owner.webhookDelivery.count({ where: { eventId } })).toBe(1);
    await repository.markPublished(claimed);
    expect(
      (await owner.outboxEvent.findUniqueOrThrow({ where: { id: eventId } }))
        .status,
    ).toBe('PUBLISHED');
  });
  it('does not materialize inactive/deleted endpoints or cross-tenant subscriptions', async () => {
    await owner.webhookEndpoint.update({
      where: { id: endpointId },
      data: { isActive: false },
    });
    const otherEvent = await event('shipment.returned', otherTenantId);
    const claims = await repository.claim(50);
    for (const claim of claims)
      expect(await repository.materialize(claim)).toEqual([]);
    expect(claims.map((row) => row.id)).toContain(otherEvent);
    expect(
      await owner.webhookDelivery.count({
        where: { eventId: { in: claims.map((row) => row.id) } },
      }),
    ).toBe(0);
  });
  it('denies mismatched tenant loads and worker payload edits', async () => {
    const [claim] = await repository.claim(50);
    if (!claim) throw new Error('Claim missing');
    const [job] = await repository.materialize(claim);
    if (!job) throw new Error('Job missing');
    expect(
      await repository.load({ ...job, tenantId: otherTenantId }),
    ).toBeNull();
    await expect(
      db.withSystemJobContext(
        FANOUT_SYSTEM_JOB,
        'outbox.update',
        (tx) =>
          tx.outboxEvent.updateMany({
            where: { id: eventId },
            data: { payload: {} },
          }),
        { tenantId },
      ),
    ).rejects.toThrow();
  });
  it('recovers expired lease and preserves delivery identity after scheduling failure', async () => {
    const [claim] = await repository.claim(50);
    if (!claim) throw new Error('Claim missing');
    const jobs = await repository.materialize(claim);
    await owner.outboxEvent.update({
      where: { id: eventId },
      data: { availableAt: new Date(0) },
    });
    const [reclaimed] = await repository.claim(50);
    if (!reclaimed) throw new Error('Reclaimed missing');
    expect(await repository.materialize(reclaimed)).toEqual(jobs);
    await repository.markPublished(claim);
    expect(
      (await owner.outboxEvent.findUniqueOrThrow({ where: { id: eventId } }))
        .status,
    ).toBe('PENDING');
  });
  it('keeps health stable on retry, fails after five terminal deliveries, recovers on ACK', async () => {
    for (let i = 0; i < 5; i++) {
      if (i) await event();
      const [claim] = await repository.claim(50);
      if (!claim) throw new Error('Claim missing');
      const [job] = await repository.materialize(claim);
      if (!job) throw new Error('Job missing');
      await repository.markPublished(claim);
      await repository.record(job, {
        status: 'PENDING',
        didPost: true,
        responseCode: 503,
        lastError: 'FANOUT.HTTP_503',
        nextAttemptAt: new Date(),
      });
      await repository.record(job, {
        status: 'EXHAUSTED',
        didPost: true,
        responseCode: 503,
        lastError: 'FANOUT.HTTP_503',
        nextAttemptAt: null,
      });
    }
    expect(
      (
        await owner.webhookEndpoint.findUniqueOrThrow({
          where: { id: endpointId },
        })
      ).status,
    ).toBe('FAILED');
    await event();
    const [claim] = await repository.claim(50);
    if (!claim) throw new Error('Claim missing');
    const [job] = await repository.materialize(claim);
    if (!job) throw new Error('Job missing');
    await repository.record(job, {
      status: 'DELIVERED',
      didPost: true,
      responseCode: 204,
      lastError: null,
      nextAttemptAt: null,
    });
    expect(
      (
        await owner.webhookEndpoint.findUniqueOrThrow({
          where: { id: endpointId },
        })
      ).status,
    ).toBe('HEALTHY');
    expect(await repository.load(job)).toBeNull();
  });
  it('publisher uses current RLS scope and rolls back with the business transaction', async () => {
    const id = randomUUID();
    const context = {
      actorScope: 'PLATFORM' as const,
      platformUserId: adminId,
      tenantId,
      warehouseId,
      action: 'shipment.update' as const,
    };
    await expect(
      api.withOrcaContext(context, async (tx) => {
        await publishOutboxEvent(tx, {
          eventId: id,
          topic: 'shipment.status_changed',
          schemaVersion: 1,
          occurredAt: '2026-10-07T00:00:00Z',
          payload: payload(),
        });
        throw new Error('rollback business');
      }),
    ).rejects.toThrow('rollback business');
    expect(await owner.outboxEvent.count({ where: { id } })).toBe(0);
    await api.withOrcaContext(context, (tx) =>
      publishOutboxEvent(tx, {
        eventId: id,
        topic: 'shipment.status_changed',
        schemaVersion: 1,
        occurredAt: '2026-10-07T00:00:00Z',
        payload: payload(),
      }),
    );
    expect(
      (await owner.outboxEvent.findUniqueOrThrow({ where: { id } })).tenantId,
    ).toBe(tenantId);
  });
  const redisTest =
    process.env['FANOUT_TEST_REDIS_URL'] &&
    process.env['FANOUT_TEST_TLS_CERT'] &&
    process.env['FANOUT_TEST_TLS_KEY']
      ? it
      : it.skip;
  redisTest(
    'replays a lost pending job through real Redis with stable job ID',
    async () => {
      const testRedisUrl = process.env['FANOUT_TEST_REDIS_URL'];
      if (!testRedisUrl) throw new Error('FANOUT_TEST_REDIS_URL required');
      const url = new URL(testRedisUrl);
      if (url.hostname !== '127.0.0.1' || !['16379', '6379'].includes(url.port))
        throw new Error('Dedicated local test Redis required');
      const connection = { host: url.hostname, port: Number(url.port) };
      const queue = new Queue<WebhookDeliveryJob>(WEBHOOK_DELIVERY_QUEUE, {
        connection,
        prefix: `test-${randomUUID()}`,
      });
      const deliveryConfig = Object.assign(new WebhookDeliveryConfig(), {
        backoffMs: 10,
        timeoutMs: 300,
      });
      const service = new FanoutService(repository, queue, deliveryConfig);
      let worker: Worker<WebhookDeliveryJob> | undefined;
      const received: Array<{ eventId: string; body: string }> = [];
      let receiverDown = false;
      const receiver = createServer(
        {
          cert: readFileSync(process.env['FANOUT_TEST_TLS_CERT'] ?? ''),
          key: readFileSync(process.env['FANOUT_TEST_TLS_KEY'] ?? ''),
        },
        (request, response) => {
          const chunks: Buffer[] = [];
          request.on('data', (chunk: Buffer) => chunks.push(chunk));
          request.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            if (
              request.headers['x-smartchain-signature'] !==
              signWebhookBody(body, 'test-only-secret')
            ) {
              response.writeHead(401).end();
              return;
            }
            received.push({
              eventId: String(request.headers['x-orca-event-id']),
              body,
            });
            if (receiverDown) {
              response.writeHead(503).end();
              return;
            }
            if (received.length === 1) response.writeHead(503).end();
            else if (received.length !== 2) response.writeHead(204).end();
            // Second request deliberately times out; the retry must retain the same bytes/id.
          });
        },
      );
      await new Promise<void>((resolve) =>
        receiver.listen(0, '127.0.0.1', resolve),
      );
      const address = receiver.address();
      if (!address || typeof address === 'string')
        throw new Error('HTTPS receiver unavailable');
      const receiverUrl = `https://127.0.0.1:${address.port}/hook`;
      try {
        await owner.webhookEndpoint.update({
          where: { id: endpointId },
          data: { url: receiverUrl, secret: encryptSecret('test-only-secret') },
        });
        await service.processPendingEvents();
        const delivery = await owner.webhookDelivery.findFirstOrThrow({
          where: { eventId },
        });
        const lost = await queue.getJob(delivery.id);
        expect(lost?.id).toBe(delivery.id);
        if (lost) await lost.remove();
        expect(
          await service.replayPending(tenantId, new Date(Date.now() + 1000)),
        ).toBe(1);
        const transport = new WebhookDeliveryTransport(deliveryConfig);
        // Local HTTPS is permitted only at this test boundary; production URL guard stays intact.
        jest.spyOn(transport, 'validate').mockResolvedValue();
        const posted = jest.spyOn(transport, 'post');
        const processor = new WebhookDeliveryProcessor(
          repository,
          transport,
          deliveryConfig,
        );
        const completed = new Promise<void>((resolve, reject) => {
          worker = new Worker<WebhookDeliveryJob>(
            WEBHOOK_DELIVERY_QUEUE,
            (job) => processor.process(job),
            { connection, prefix: queue.opts.prefix },
          );
          worker.on('completed', () => resolve());
          worker.on('failed', (job, error) => {
            if (!job || job.attemptsMade >= (job.opts.attempts ?? 6))
              reject(error);
          });
          worker.on('error', reject);
        });
        await completed;
        expect(
          (
            await owner.webhookDelivery.findUniqueOrThrow({
              where: { id: delivery.id },
            })
          ).status,
        ).toBe('DELIVERED');
        expect(posted).toHaveBeenCalledTimes(3);
        expect(received).toHaveLength(3);
        expect(new Set(received.map((item) => item.eventId))).toEqual(
          new Set([eventId]),
        );
        expect(new Set(received.map((item) => item.body)).size).toBe(1);
        expect(
          (
            await owner.webhookDelivery.findUniqueOrThrow({
              where: { id: delivery.id },
            })
          ).attempts,
        ).toBe(3);
        const original = received[0];
        if (!original) throw new Error('No HTTPS evidence');
        const rejected = await fetch(receiverUrl, {
          method: 'POST',
          body: original.body + ' ',
          headers: {
            'X-SmartChain-Signature': signWebhookBody(
              original.body,
              'test-only-secret',
            ),
          },
        });
        expect(rejected.status).toBe(401);
        expect(
          await service.replayPending(tenantId, new Date(Date.now() + 1000)),
        ).toBe(0);
        receiverDown = true;
        const failedEvents = await Promise.all(
          Array.from({ length: 5 }, () => event()),
        );
        await service.processPendingEvents();
        const waitFor = async (predicate: () => Promise<boolean>) => {
          const deadline = Date.now() + 10000;
          while (!(await predicate())) {
            if (Date.now() > deadline)
              throw new Error('Delivery outcome deadline exceeded');
            await new Promise<void>((resolve) => setTimeout(resolve, 25));
          }
        };
        await waitFor(
          async () =>
            (await owner.webhookDelivery.count({
              where: { eventId: { in: failedEvents }, status: 'EXHAUSTED' },
            })) === 5,
        );
        expect(
          (
            await owner.webhookEndpoint.findUniqueOrThrow({
              where: { id: endpointId },
            })
          ).status,
        ).toBe('FAILED');
        const terminal = await owner.webhookDelivery.findFirstOrThrow({
          where: { eventId: { in: failedEvents } },
        });
        expect(terminal.attempts).toBe(6);
        const postCount = received.length;
        await new Promise<void>((resolve) => setTimeout(resolve, 400));
        expect(received.length).toBe(postCount); // terminal jobs do not retry forever
        receiverDown = false;
        const oldJob = await queue.getJob(terminal.id);
        await oldJob?.remove();
        const replay = await repository.resetTerminal(tenantId, terminal.id);
        await queue.add(
          'deliver',
          replay,
          deliveryConfig.jobOptions(replay.deliveryId),
        );
        await waitFor(
          async () =>
            (
              await owner.webhookDelivery.findUniqueOrThrow({
                where: { id: terminal.id },
              })
            ).status === 'DELIVERED',
        );
        expect(
          (
            await owner.webhookDelivery.findUniqueOrThrow({
              where: { id: terminal.id },
            })
          ).attempts,
        ).toBe(7);
        expect(received.at(-1)?.eventId).toBe(terminal.eventId);
        expect(
          (
            await owner.webhookEndpoint.findUniqueOrThrow({
              where: { id: endpointId },
            })
          ).status,
        ).toBe('HEALTHY');
      } finally {
        await worker?.close();
        await queue.obliterate({ force: true });
        await queue.close();
        receiver.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          receiver.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
  );
});
