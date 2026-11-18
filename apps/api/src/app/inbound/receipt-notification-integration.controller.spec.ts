import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ApiKeyAuthService, AuthGuard, IamService } from '@orca/iam';
import { ReceiptNotificationService } from '@orca/inventory';
import { ApplicationError } from '@orca/shared';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ReceiptNotificationIntegrationController } from './receipt-notification-integration.controller';

const id = '00000000-0000-4000-8000-000000000001';
const keyId = '00000000-0000-4000-8000-000000000002';
const ownerId = '00000000-0000-4000-8000-000000000003';
const principal = {
  tenantId: id,
  apiKeyId: keyId,
  notificationOwnerUserId: ownerId,
  scopes: ['notifications:deliver'],
};
const headers = {
  'X-Api-Key': 'synthetic-notification-key',
  'Content-Type': 'application/json',
};

describe('WF-05 integration API key HTTP boundary', () => {
  let app: INestApplication, url: string;
  const auth = { authenticate: jest.fn() },
    iam = { authenticate: jest.fn() };
  const notifications = {
    pending: jest.fn(),
    get: jest.fn(),
    claim: jest.fn(),
    outcome: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ReceiptNotificationIntegrationController],
      providers: [
        { provide: ApiKeyAuthService, useValue: auth },
        { provide: IamService, useValue: iam },
        { provide: ReceiptNotificationService, useValue: notifications },
        I18nMessageService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/integrations/asn-notifications`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    auth.authenticate.mockResolvedValue(principal);
    notifications.pending.mockResolvedValue({ items: [] });
    notifications.get.mockResolvedValue({ id });
    notifications.claim.mockResolvedValue({ id, shouldSend: true });
    notifications.outcome.mockResolvedValue({ id, status: 'DELIVERED' });
  });
  const post = (action: string, body: unknown) =>
    fetch(`${url}/${id}/${action}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  it('uses the verified key tenant, Owner delegation and claim key, without interactive login', async () => {
    const response = await post('claim', { claimRef: id });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { shouldSend: true },
    });
    expect(auth.authenticate).toHaveBeenCalledWith(headers['X-Api-Key'], [
      'notifications:deliver',
    ]);
    expect(iam.authenticate).not.toHaveBeenCalled();
    expect(notifications.claim).toHaveBeenCalledWith(
      id,
      { claimRef: id },
      {
        actorScope: 'TENANT',
        sellerUserId: ownerId,
        tenantId: id,
        notificationApiKeyId: keyId,
        action: 'asn_notification.update',
      },
    );
  });
  it('requires the integration key even when a Seller JWT is supplied', async () => {
    expect(
      (
        await fetch(url, {
          headers: { Authorization: 'Bearer synthetic-owner' },
        })
      ).status,
    ).toBe(401);
    expect(notifications.pending).not.toHaveBeenCalled();
  });
  it('returns 401 for expired or revoked credentials and does not read or claim', async () => {
    auth.authenticate.mockRejectedValue(
      new ApplicationError({
        category: 'AUTHENTICATION',
        code: 'AUTH.UNAUTHENTICATED',
        message: 'Unauthenticated',
      }),
    );
    expect((await fetch(url, { headers })).status).toBe(401);
    expect(notifications.pending).not.toHaveBeenCalled();
  });
  it('rejects keys with an order scope or missing Owner delegation', async () => {
    for (const value of [
      { ...principal, scopes: ['orders:write'] },
      { ...principal, notificationOwnerUserId: undefined },
    ]) {
      auth.authenticate.mockResolvedValue(value);
      expect((await fetch(url, { headers })).status).toBe(403);
    }
    expect(notifications.pending).not.toHaveBeenCalled();
  });
  it.each([
    { claimRef: id, tenantId: id },
    { claimRef: id, recipient: 'other@example.test' },
    { claimRef: id, notificationApiKeyId: id },
    { claimRef: 'invalid' },
  ])('rejects client-supplied delivery authority %j', async (body) => {
    expect((await post('claim', body)).status).toBe(400);
    expect(notifications.claim).not.toHaveBeenCalled();
  });
  it('exposes bounded reads and outcome recording through the same seller-scoped key', async () => {
    expect((await fetch(url + '?tenantId=ignored', { headers })).status).toBe(
      200,
    );
    expect((await fetch(`${url}/${id}`, { headers })).status).toBe(200);
    expect(
      (await post('outcome', { claimRef: id, status: 'DELIVERED' })).status,
    ).toBe(200);
    expect(notifications.pending).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: id,
        action: 'asn_notification.read',
      }),
    );
    expect(notifications.outcome).toHaveBeenCalledWith(
      id,
      { claimRef: id, status: 'DELIVERED' },
      expect.objectContaining({ notificationApiKeyId: keyId }),
    );
  });
});
