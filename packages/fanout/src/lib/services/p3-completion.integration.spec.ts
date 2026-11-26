import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import {
  createServer as createSmtpServer,
  type Server as SmtpServer,
} from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '@orca/db';
import { SmtpEmailTransport } from '@orca/iam';
import { Queue, Worker, type Job } from 'bullmq';
import { PrismaWebhookDeliveryRepository } from '../repositories/prisma-webhook-delivery.repository';
import { WebhookDeliveryConfig } from '../config/webhook-delivery.config';
import { WebhookDeliveryTransport } from '../adapters/webhook-delivery.transport';
import { WebhookDeliveryProcessor } from './webhook-delivery.processor';
import { WarehouseReturnNotifier } from './warehouse-return-notifier.service';
import { encryptSecret } from '../webhooks/webhook-secret-crypto';
import { signWebhookBody } from '../webhooks/webhook-hmac';
import type { WebhookDeliveryJob } from '../repositories/webhook-delivery.repository';
const enabled =
  process.env['P3_COMPLETION'] === '1' &&
  process.env['ORCA_DISPOSABLE_DB'] === '1';
(enabled ? describe : describe.skip)(
  'P3 signed seller notification and warehouse SMTP over real disposable services',
  () => {
    jest.setTimeout(30000);
    let owner: PrismaClient,
      db: PrismaService,
      repository: PrismaWebhookDeliveryRepository,
      server: Server,
      smtp: SmtpServer,
      queue: Queue<WebhookDeliveryJob>,
      worker: Worker,
      mail: SmtpEmailTransport;
    let endpointId: string, tenantId: string, url: string, smtpPort: number;
    let posts = 0,
      acceptedMessages = 0;
    const bodies: string[] = [];
    const secret = 'p3-synthetic-channel-secret',
      oldKey = process.env['CREDENTIAL_ENCRYPTION_KEY'],
      config = new WebhookDeliveryConfig();
    beforeAll(async () => {
      process.env['CREDENTIAL_ENCRYPTION_KEY'] =
        randomBytes(32).toString('hex');
      for (const key of ['BILLING_TEST_OWNER_URL', 'BILLING_TEST_WORKER_URL']) {
        const u = new URL(process.env[key] ?? '');
        if (u.hostname !== '127.0.0.1' || !u.pathname.endsWith('_test'))
          throw new Error('Disposable DB required');
      }
      owner = new PrismaClient({
        datasourceUrl: process.env['BILLING_TEST_OWNER_URL'],
      });
      db = new PrismaService({
        datasourceUrl: process.env['BILLING_TEST_WORKER_URL'],
      });
      repository = new PrismaWebhookDeliveryRepository(db, config);
      // Use the seller exercised by reverse dispatch, rather than an arbitrary
      // recall event left by the additional inventory suites.
      const [fixtureEvent] = await owner.$queryRaw<{ id: string }[]>`
        SELECT e.id FROM outbox_events e
        WHERE e.type='recall.customer_notification' AND EXISTS (
          SELECT 1 FROM outbox_events b
          WHERE b.tenant_id=e.tenant_id AND b.type='return.reverse_booked'
        ) ORDER BY e.created_at DESC LIMIT 1`;
      if (!fixtureEvent)
        throw new Error('Reverse dispatch notification fixture required');
      const event = await owner.outboxEvent.findUniqueOrThrow({
        where: { id: fixtureEvent.id },
      });
      tenantId = event.tenantId ?? '';
      server = createServer((req, res) => {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          expect(req.headers['x-orca-signature']).toBe(
            signWebhookBody(body, secret),
          );
          const event = JSON.parse(body) as Record<string, unknown>;
          expect(req.headers['x-orca-event-id']).toBe(event['eventId']);
          expect(body).not.toMatch(
            /recipientPhone|apiToken|shippingFee|pickupAddress|0900000/,
          );
          bodies.push(body);
          posts++;
          res.writeHead(posts === 1 ? 503 : 204);
          res.end();
        });
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Receiver address');
      url = `http://127.0.0.1:${address.port}/seller-channel`;
      endpointId = (
        await owner.webhookEndpoint.create({
          data: {
            id: randomUUID(),
            tenantId,
            url,
            secret: encryptSecret(secret),
            eventTypes: [
              'recall.customer_notification',
              'return.reverse_booked',
              'return.tracking_changed',
            ],
            isActive: true,
          },
        })
      ).id;
      smtp = createSmtpServer((socket) => {
        socket.setEncoding('utf8');
        socket.write('220 synthetic SMTP\r\n');
        let buffer = '',
          data = false;
        socket.on('data', (chunk) => {
          buffer += chunk;
          let end: number;
          while ((end = buffer.indexOf('\r\n')) >= 0) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (data) {
              if (line === '.') {
                data = false;
                acceptedMessages++;
                socket.write('250 accepted\r\n');
              }
              continue;
            }
            if (line.startsWith('EHLO') || line.startsWith('HELO'))
              socket.write('250 synthetic\r\n');
            else if (line === 'DATA') {
              data = true;
              socket.write('354 end with dot\r\n');
            } else if (line === 'QUIT') {
              socket.end('221 bye\r\n');
            } else socket.write('250 OK\r\n');
          }
        });
      });
      await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
      const smtpAddress = smtp.address();
      if (!smtpAddress || typeof smtpAddress === 'string')
        throw new Error('SMTP address');
      smtpPort = smtpAddress.port;
    });
    afterAll(async () => {
      await worker?.close();
      await queue?.close();
      mail?.onModuleDestroy();
      await new Promise<void>((r) => server?.close(() => r()));
      await new Promise<void>((r) => smtp?.close(() => r()));
      await owner?.$disconnect();
      await db?.$disconnect();
      if (oldKey === undefined) delete process.env['CREDENTIAL_ENCRYPTION_KEY'];
      else process.env['CREDENTIAL_ENCRYPTION_KEY'] = oldKey;
    });
    it('delivers a signed customer notice, retries a 503 with stable identity, and refuses cross-seller loads', async () => {
      const source = await owner.outboxEvent.findFirstOrThrow({
        where: { type: 'recall.customer_notification', tenantId },
      });
      const event = {
        id: source.id,
        tenantId,
        type: source.type,
        availableAt: source.availableAt,
      };
      const jobs = await repository.materialize(event);
      expect(jobs).toHaveLength(1);
      const job = jobs[0];
      if (!job) throw new Error('Delivery required');
      expect(
        await repository.load({ ...job, tenantId: randomUUID() }),
      ).toBeNull();
      const receiver = url;
      class LocalReceiver extends WebhookDeliveryTransport {
        override async validate(target: string) {
          if (target !== receiver) throw new Error('Fixture receiver only');
        }
      }
      const processor = new WebhookDeliveryProcessor(
          repository,
          new LocalReceiver(config),
          config,
        ),
        redis = new URL(process.env['REDIS_URL'] ?? '');
      const connection = { host: '127.0.0.1', port: Number(redis.port) },
        name = `p3-notice-${randomUUID()}`;
      queue = new Queue(name, { connection });
      worker = new Worker(
        name,
        (j: Job<WebhookDeliveryJob>) => processor.process(j),
        { connection },
      );
      worker.on('error', () => undefined);
      worker.on('failed', () => undefined);
      await queue.add('deliver', job, {
        jobId: job.deliveryId,
        attempts: 2,
        backoff: { type: 'fixed', delay: 50 },
      });
      let result;
      for (let n = 0; n < 100; n++) {
        result = await owner.webhookDelivery.findUnique({
          where: { id: job.deliveryId },
        });
        if (result?.status === 'DELIVERED') break;
        await delay(50);
      }
      expect(result).toMatchObject({
        status: 'DELIVERED',
        attempts: 2,
        responseCode: 204,
      });
      expect(posts).toBe(2);
      expect(JSON.parse(bodies[0] ?? '{}').eventId).toBe(
        JSON.parse(bodies[1] ?? '{}').eventId,
      );
      expect(await repository.materialize(event)).toHaveLength(0);
      await owner.webhookEndpoint.update({
        where: { id: endpointId },
        data: { isActive: false },
      });
      const other = await owner.outboxEvent.findFirstOrThrow({
        where: { type: 'return.reverse_booked', tenantId },
      });
      await expect(
        repository.materialize({
          id: other.id,
          tenantId,
          type: other.type,
          availableAt: other.availableAt,
        }),
      ).rejects.toMatchObject({ code: 'FANOUT.SUBSCRIBER_REQUIRED' });
    });
    it('notifies the original warehouse through SMTP once and never treats the email as physical receipt', async () => {
      mail = new SmtpEmailTransport(
        new ConfigService({
          NODE_ENV: 'test',
          SMTP_HOST: '127.0.0.1',
          SMTP_PORT: smtpPort,
          SMTP_FROM: 'synthetic@orca.test',
          SMTP_SECURE: false,
          SMTP_REQUIRE_TLS: false,
        }),
      );
      const notifier = new WarehouseReturnNotifier(db, mail, config);
      const result = await notifier.deliver();
      expect(result.delivered).toBeGreaterThan(0);
      expect(acceptedMessages).toBe(result.delivered);
      await notifier.deliver();
      expect(acceptedMessages).toBe(result.delivered);
      const rows = await owner.$queryRaw<
        { count: bigint }[]
      >`SELECT count(*) FROM warehouse_return_notices WHERE status='DELIVERED'`;
      expect(Number(rows[0]?.count)).toBe(result.delivered);
    });
  },
);
