import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { ApplicationError } from '@orca/shared';
import { CarrierWebhookSettingsService } from '@orca/tracking';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PlatformCarrierWebhooksController } from './platform-carrier-webhooks.controller';

describe('Inbound carrier webhook configuration HTTP', () => {
  let app: INestApplication, url: string;
  const actor: AuthPrincipal = {
    userId: randomUUID(),
    sessionId: randomUUID(),
    tenantId: null,
    actorScope: 'PLATFORM',
    email: 'admin@example.test',
    fullName: 'Admin',
    phone: null,
    avatarUrl: null,
    roles: ['ORCA_ADMIN'],
    permissions: [],
  };
  const iam = { authenticate: jest.fn() };
  const service = { list: jest.fn(), update: jest.fn() };
  const input = {
    publicBaseUrl: 'https://api.example.test',
    token: 'synthetic-secret-012345678901234567890',
    enabled: true,
    expectedVersion: 0,
  };
  const request = (body?: unknown, authenticated = true) =>
    fetch(
      `${url}/v1/platform/carrier-webhooks${body === undefined ? '' : '/GHN'}`,
      {
        method: body === undefined ? 'GET' : 'PATCH',
        headers: {
          ...(authenticated ? { Authorization: 'Bearer test-token' } : {}),
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      controllers: [PlatformCarrierWebhooksController],
      providers: [
        { provide: CarrierWebhookSettingsService, useValue: service },
        { provide: IamService, useValue: iam },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
        I18nMessageService,
      ],
    }).compile();
    app = ref.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(actor);
  });

  it('requires authentication', async () => {
    expect((await request(undefined, false)).status).toBe(401);
    expect(service.list).not.toHaveBeenCalled();
  });
  it.each([
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
    'SUPER_ADMIN',
  ])('denies %s read and configuration', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...actor,
      roles: [role],
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? randomUUID() : null,
    });
    expect((await request()).status).toBe(403);
    expect((await request(input)).status).toBe(403);
    expect(service.list).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
  });
  it('returns safe metadata in the shared envelope with no-store', async () => {
    const data = {
      carrierCode: 'GHN',
      version: 1,
      enabled: true,
      hasToken: true,
    };
    service.list.mockResolvedValue([data]);
    service.update.mockResolvedValue(data);
    const response = await request(input);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json();
    expect(body).toMatchObject({
      success: true,
      data,
      meta: { path: '/v1/platform/carrier-webhooks/GHN' },
    });
    expect(JSON.stringify(body)).not.toContain(input.token);
    expect(service.update).toHaveBeenCalledWith(
      {
        actorScope: 'PLATFORM',
        platformUserId: actor.userId,
        action: 'carrier.update',
      },
      'GHN',
      input,
    );
  });
  it.each([
    { token: 'short' },
    { token: 'a'.repeat(129) },
    { token: null },
    { expectedVersion: -1 },
    { enabled: 'true' },
    { environment: 'PRODUCTION' },
    { tenantId: randomUUID() },
  ])('rejects invalid or client-owned input %j', async (change) => {
    const response = await request({ ...input, ...change });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'VALIDATION.INVALID_REQUEST' },
    });
    expect(service.update).not.toHaveBeenCalled();
  });
  it('maps concurrent changes to 409 without exposing the secret', async () => {
    service.update.mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'TRACKING.WEBHOOK_SETTINGS_STALE',
        message: 'Reload configuration.',
      }),
    );
    const response = await request(input);
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain(input.token);
  });
});
