import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import { PrismaService } from '@orca/db';
import {
  CarrierWebhookService,
  CarrierWebhookSettingsService,
} from '@orca/tracking';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { CarrierWebhookController } from './carrier-webhook.controller';

describe('Carrier webhook HTTP admission', () => {
  let app: INestApplication;
  let url: string;
  const createMany = jest.fn();
  const queryRaw = jest.fn();
  const transaction = jest.fn((operation: (tx: unknown) => unknown) =>
    operation({ $queryRaw: queryRaw, carrierWebhookReceipt: { createMany } }),
  );
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CarrierWebhookController],
      providers: [
        CarrierWebhookService,
        CarrierWebhookSettingsService,
        {
          provide: PrismaService,
          useValue: {
            $transaction: transaction,
            systemSetting: { findUnique: async () => null },
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key.startsWith('CARRIER_WEBHOOK_TOKEN_')
                ? 'test-only-token'
                : undefined,
          },
        },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
        I18nMessageService,
      ],
    }).compile();
    app = module.createNestApplication({ rawBody: true });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    createMany.mockResolvedValue({ count: 1 });
    queryRaw.mockResolvedValue([]);
  });

  it('receives GHN JSON using the actual raw body and configured custom header', async () => {
    const response = await fetch(`${url}/v1/webhooks/carriers/GHN`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Orca-Webhook-Token': 'test-only-token',
      },
      body: JSON.stringify({
        Type: 'switch_status',
        Status: 'delivered',
        OrderCode: 'TEST-A',
        Time: '2026-10-18T01:00:00Z',
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { accepted: true },
    });
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            carrierCode: 'GHN',
            trackingNumber: 'TEST-A',
            mappedStatus: 'DELIVERED',
          }),
        ],
      }),
    );
  });

  it('receives GHTK URL-encoded timestamps without dropping their timezone', async () => {
    const response = await fetch(
      `${url}/v1/webhooks/carriers/GHTK?hash=test-only-token`,
      {
        method: 'POST',
        body: new URLSearchParams({
          label_id: 'TEST-B',
          status_id: '5',
          action_time: '2026-10-18T08:00:00+07:00',
        }),
      },
    );
    expect(response.status).toBe(200);
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            carrierCode: 'GHTK',
            eventTime: new Date('2026-10-18T01:00:00Z'),
          }),
        ],
      }),
    );
  });

  it('rejects a forged callback without accessing the database', async () => {
    const response = await fetch(
      `${url}/v1/webhooks/carriers/GHTK?hash=wrong-test-token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      },
    );
    expect(response.status).toBe(401);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('never acknowledges successful admission if durable persistence fails', async () => {
    createMany.mockRejectedValueOnce(
      new Error('test-only persistence failure'),
    );
    const response = await fetch(`${url}/v1/webhooks/carriers/GHN`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Orca-Webhook-Token': 'test-only-token',
      },
      body: JSON.stringify({
        Type: 'switch_status',
        Status: 'delivered',
        OrderCode: 'TEST-C',
        Time: '2026-10-18T01:00:00Z',
      }),
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ success: false });
  });
});
