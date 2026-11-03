import { randomUUID, randomBytes } from 'node:crypto';
import { Job, UnrecoverableError } from 'bullmq';
import { WebhookDeliveryProcessor } from './webhook-delivery.processor';
import { WebhookDeliveryConfig } from '../config/webhook-delivery.config';
import {
  WebhookDeliveryRepository,
  type WebhookDeliveryContext,
  type WebhookDeliveryJob,
} from '../repositories/webhook-delivery.repository';
import { WebhookDeliveryTransport } from '../adapters/webhook-delivery.transport';
import {
  encryptSecret,
  WEBHOOK_SECRET_HEADER,
} from '../webhooks/webhook-secret-crypto';
import { signWebhookBody } from '../webhooks/webhook-hmac';

describe('Webhook delivery processor', () => {
  let repository: jest.Mocked<WebhookDeliveryRepository>;
  let transport: jest.Mocked<WebhookDeliveryTransport>;
  let context: WebhookDeliveryContext;
  let processor: WebhookDeliveryProcessor;
  let job: Job<WebhookDeliveryJob>;
  const secret = 'test-only-endpoint-secret';
  const originalKey = process.env['CREDENTIAL_ENCRYPTION_KEY'];
  beforeAll(() => {
    process.env['CREDENTIAL_ENCRYPTION_KEY'] = randomBytes(32).toString('hex');
  });
  afterAll(() => {
    if (originalKey === undefined)
      delete process.env['CREDENTIAL_ENCRYPTION_KEY'];
    else process.env['CREDENTIAL_ENCRYPTION_KEY'] = originalKey;
  });
  beforeEach(() => {
    const tenantId = randomUUID(),
      eventId = randomUUID(),
      warehouseId = randomUUID(),
      deliveryId = randomUUID();
    const time = '2026-10-07T00:00:00Z';
    context = {
      endpoint: {
        id: randomUUID(),
        tenantId,
        url: 'https://receiver.example.test/hook',
        secret: encryptSecret(secret),
        isActive: true,
        deletedAt: null,
        eventTypes: ['shipment.status_changed'],
      },
      event: {
        id: eventId,
        tenantId,
        warehouseId,
        type: 'shipment.status_changed',
        schemaVersion: 1,
        ownerScope: 'TENANT',
        payload: {
          eventId,
          eventType: 'shipment.status_changed',
          schemaVersion: 1,
          occurredAt: time,
          recordedAt: time,
          ownerScope: 'TENANT',
          tenantId,
          warehouseId,
          payload: {
            shipmentId: randomUUID(),
            fulfillmentOrderId: randomUUID(),
            orderId: randomUUID(),
            carrierCode: 'GHN',
            externalEventId: 'c-1',
            eventTime: time,
            previousStatus: 'PICKED_UP',
            status: 'IN_TRANSIT',
            correlationId: randomUUID(),
          },
        },
      },
      delivery: { id: deliveryId, tenantId, eventId, status: 'PENDING' },
    } as unknown as WebhookDeliveryContext;
    repository = {
      load: jest.fn().mockResolvedValue(context),
      record: jest.fn().mockResolvedValue(undefined),
      claim: jest.fn(),
      materialize: jest.fn(),
      markPublished: jest.fn(),
      release: jest.fn(),
      pending: jest.fn(),
      resetTerminal: jest.fn(),
    };
    transport = Object.assign(
      new WebhookDeliveryTransport(new WebhookDeliveryConfig()),
      {
        validate: jest.fn().mockResolvedValue(undefined),
        post: jest.fn().mockResolvedValue(204),
      },
    );
    processor = new WebhookDeliveryProcessor(
      repository,
      transport,
      new WebhookDeliveryConfig(),
    );
    job = {
      data: { deliveryId, tenantId, correlationId: eventId },
      opts: { attempts: 6 },
      attemptsMade: 0,
    } as Job<WebhookDeliveryJob>;
  });
  it('projects a seller delivery intent to the subscribed business topic with a fresh signed time', async () => {
    const eventId = context.event.id,
      tenantId = job.data.tenantId,
      time = '2026-10-01T00:00:00.000Z';
    const payload = {
      topic: 'payout.sent',
      resourceId: randomUUID(),
      sourceVersion: '1',
      occurredAt: time,
      notBefore: time,
      expiresAt: null,
    };
    context.endpoint.eventTypes = ['payout.sent'];
    Object.assign(context.event, {
      warehouseId: null,
      type: 'seller.notification_requested',
      payload: {
        eventId,
        eventType: 'seller.notification_requested',
        schemaVersion: 1,
        occurredAt: time,
        recordedAt: time,
        ownerScope: 'TENANT',
        tenantId,
        warehouseId: null,
        payload,
      },
    });
    await processor.process(job);
    const call = transport.post.mock.calls[0];
    if (!call) throw new Error('Expected a signed delivery');
    const [, body, headers] = call;
    expect(JSON.parse(body)).toMatchObject({
      eventId,
      tenantId,
      topic: 'payout.sent',
      data: payload,
      sentAt: expect.any(String),
    });
    expect(headers[WEBHOOK_SECRET_HEADER]).toBe(signWebhookBody(body, secret));
    expect(body).not.toContain('recipient');
    expect(body).not.toContain('seller.notification_requested');
  });
  it('signs exact transmitted bytes and records a 2xx ACK', async () => {
    await processor.process(job);
    const call = transport.post.mock.calls[0];
    expect(call).toBeDefined();
    const [, body, headers] = call!;
    expect(headers[WEBHOOK_SECRET_HEADER]).toBe(signWebhookBody(body, secret));
    expect(headers['X-Orca-Event-Id']).toBe(context.event.id);
    expect(body).not.toContain(secret);
    expect(repository.record).toHaveBeenCalledWith(
      job.data,
      expect.objectContaining({
        status: 'DELIVERED',
        didPost: true,
        responseCode: 204,
        nextAttemptAt: null,
      }),
    );
  });
  it('signs a fresh delivery timestamp for an old ASN receipt without prices or recipient data', async () => {
    const occurredAt = '2026-10-01T00:00:00.000Z';
    context.event.type = 'asn.received';
    context.endpoint.eventTypes = ['asn.received'];
    context.event.payload = {
      eventId: context.event.id,
      eventType: 'asn.received',
      schemaVersion: 1,
      occurredAt,
      recordedAt: occurredAt,
      ownerScope: 'TENANT',
      tenantId: context.event.tenantId,
      warehouseId: context.event.warehouseId,
      payload: {
        asnId: randomUUID(),
        asnCode: 'ASN-TEST',
        receiptId: randomUUID(),
        reviewId: randomUUID(),
        receiptVersion: 4,
        receivedQty: 5,
        acceptedQty: 3,
        quarantinedQty: 1,
        rejectedQty: 1,
      },
    };
    await processor.process(job);
    const call = transport.post.mock.calls[0];
    if (!call) throw new Error('Expected signed ASN POST');
    const [, body, headers] = call;
    const value = JSON.parse(body);
    expect(value).toMatchObject({ topic: 'asn.received', occurredAt });
    expect(Date.parse(value.sentAt)).toBeGreaterThan(Date.parse(occurredAt));
    expect(headers[WEBHOOK_SECRET_HEADER]).toBe(signWebhookBody(body, secret));
    expect(value.data).not.toHaveProperty('recipient');
    expect(value.data).not.toHaveProperty('cost');
    expect(repository.record).toHaveBeenCalledWith(
      job.data,
      expect.objectContaining({ status: 'DELIVERED' }),
    );
  });
  it('signs a delivery timestamp on shipment events so WF-07 can reject replays', async () => {
    await processor.process(job);

    const call = transport.post.mock.calls[0];
    if (!call) throw new Error('Expected signed shipment POST');
    const [, body, headers] = call;
    const value = JSON.parse(body);
    expect(Object.keys(value).sort()).toEqual(
      [
        'data',
        'eventId',
        'occurredAt',
        'schemaVersion',
        'sentAt',
        'tenantId',
        'topic',
      ].sort(),
    );
    expect(Number.isFinite(Date.parse(value.sentAt))).toBe(true);
    expect(headers[WEBHOOK_SECRET_HEADER]).toBe(signWebhookBody(body, secret));
  });
  it('delivers a seller-level available stock event that has no warehouse', async () => {
    const occurredAt = '2026-10-22T01:00:00.000Z';
    const productId = randomUUID();
    context.event.type = 'stock.available_changed';
    context.event.warehouseId = null;
    context.endpoint.eventTypes = ['stock.available_changed'];
    context.event.payload = {
      eventId: context.event.id,
      eventType: 'stock.available_changed',
      schemaVersion: 1,
      occurredAt,
      recordedAt: occurredAt,
      ownerScope: 'TENANT',
      tenantId: context.event.tenantId,
      warehouseId: null,
      payload: { productId, sku: 'SKU-1', availableQty: 7, version: 3 },
    };

    await processor.process(job);

    const call = transport.post.mock.calls[0];
    if (!call) throw new Error('Expected signed stock POST');
    const value = JSON.parse(call[1]);
    expect(value).toMatchObject({
      topic: 'stock.available_changed',
      data: { productId, sku: 'SKU-1', availableQty: 7, version: 3 },
    });
    expect(value.sentAt).toEqual(expect.any(String));
    expect(repository.record).toHaveBeenCalledWith(
      job.data,
      expect.objectContaining({ status: 'DELIVERED' }),
    );
  });
  it('rejects an available stock event that claims a warehouse', async () => {
    context.event.type = 'stock.available_changed';
    context.endpoint.eventTypes = ['stock.available_changed'];
    context.event.payload = {
      eventId: context.event.id,
      eventType: 'stock.available_changed',
      schemaVersion: 1,
      occurredAt: '2026-10-22T01:00:00.000Z',
      recordedAt: '2026-10-22T01:00:00.000Z',
      ownerScope: 'TENANT',
      tenantId: context.event.tenantId,
      warehouseId: context.event.warehouseId,
      payload: {
        productId: randomUUID(),
        sku: 'SKU-1',
        availableQty: 7,
        version: 3,
      },
    };

    await expect(processor.process(job)).rejects.toThrow();

    expect(transport.post).not.toHaveBeenCalled();
  });
  it('does not mark delivery or endpoint health failed when the local encryption key is missing', async () => {
    const key = process.env['CREDENTIAL_ENCRYPTION_KEY'];
    delete process.env['CREDENTIAL_ENCRYPTION_KEY'];
    try {
      await expect(processor.process(job)).rejects.toThrow(
        'CREDENTIAL_ENCRYPTION_KEY',
      );
      expect(repository.record).not.toHaveBeenCalled();
      expect(transport.post).not.toHaveBeenCalled();
    } finally {
      process.env['CREDENTIAL_ENCRYPTION_KEY'] = key;
    }
  });
  it.each([429, 500, 503])(
    'leaves HTTP %i pending for BullMQ retry',
    async (code) => {
      transport.post.mockResolvedValue(code);
      await expect(processor.process(job)).rejects.toThrow(
        `FANOUT.HTTP_${code}`,
      );
      expect(repository.record).toHaveBeenCalledWith(
        job.data,
        expect.objectContaining({ status: 'PENDING', didPost: true }),
      );
    },
  );
  it.each([301, 302, 400, 401, 403, 404, 422])(
    'fails HTTP %i without retry',
    async (code) => {
      transport.post.mockResolvedValue(code);
      await expect(processor.process(job)).rejects.toBeInstanceOf(
        UnrecoverableError,
      );
      expect(repository.record).toHaveBeenCalledWith(
        job.data,
        expect.objectContaining({ status: 'FAILED', nextAttemptAt: null }),
      );
    },
  );
  it('exhausts the sixth network failure without exposing its message', async () => {
    job.attemptsMade = 5;
    transport.post.mockRejectedValue(new Error(`network token=${secret}`));
    await expect(processor.process(job)).rejects.toThrow(
      'FANOUT.NETWORK_ERROR',
    );
    expect(repository.record).toHaveBeenCalledWith(
      job.data,
      expect.objectContaining({
        status: 'EXHAUSTED',
        didPost: true,
        lastError: 'FANOUT.NETWORK_ERROR',
      }),
    );
  });
  it('rejects invalid URL before decrypting or posting', async () => {
    transport.validate.mockRejectedValue(new Error('private address'));
    await expect(processor.process(job)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(transport.post).not.toHaveBeenCalled();
    expect(repository.record).toHaveBeenCalledWith(
      job.data,
      expect.objectContaining({ status: 'FAILED', didPost: false }),
    );
  });
  it('rejects plaintext secrets and unsubscribed endpoints without a POST', async () => {
    context.endpoint.secret = secret;
    await expect(processor.process(job)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(transport.post).not.toHaveBeenCalled();
    context.endpoint.eventTypes = [];
    await expect(processor.process(job)).rejects.toThrow(
      'FANOUT.ENDPOINT_DISABLED',
    );
  });
  it('skips terminal deliveries and rejects malformed jobs', async () => {
    repository.load.mockResolvedValue(null);
    await processor.process(job);
    expect(transport.post).not.toHaveBeenCalled();
    job.data = { ...job.data, deliveryId: 'bad-id' };
    await expect(processor.process(job)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });
});
