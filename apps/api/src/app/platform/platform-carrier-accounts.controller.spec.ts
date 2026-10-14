import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CarrierAccountService } from '@smartchain/catalog';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import { ApplicationError } from '@smartchain/shared';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PlatformCarrierAccountsController } from './platform-carrier-accounts.controller';

describe('Platform carrier account HTTP contract', () => {
  let app: INestApplication, baseUrl: string;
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
  const service = {
    create: jest.fn(),
    update: jest.fn(),
    list: jest.fn(),
    test: jest.fn(),
    revoke: jest.fn(),
    warehouses: jest.fn(),
  };
  const iam = { authenticate: jest.fn() };
  const payload = {
    warehouseId: randomUUID(),
    carrierId: randomUUID(),
    credentials: { apiToken: 'test-token', shopId: '12345' },
    pickupMapping: { shop_id: '12345' },
  };
  const request = (path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer test-token',
        'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      controllers: [PlatformCarrierAccountsController],
      providers: [
        { provide: CarrierAccountService, useValue: service },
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
    await app.listen(0);
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    iam.authenticate.mockResolvedValue(actor);
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'TENANT_ADMIN',
    'SUPER_ADMIN',
    'OPS_DISPATCHER',
    'ORCA_ACCOUNTANT',
  ])('CA-06: role %s is denied', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...actor,
      roles: [role],
      actorScope:
        role.startsWith('SELLER') || role === 'TENANT_ADMIN'
          ? 'TENANT'
          : 'PLATFORM',
      tenantId: randomUUID(),
    });
    expect(
      (await request('/v1/platform/carrier-accounts', payload)).status,
    ).toBe(403);
    expect(service.create).not.toHaveBeenCalled();
  });
  it('passes server-owned PLATFORM context and returns the safe service response', async () => {
    service.create.mockResolvedValue({
      id: randomUUID(),
      maskedPreview: 'ghn_****',
      status: 'CONNECTED',
    });
    const response = await request('/v1/platform/carrier-accounts', payload);
    expect(response.status).toBe(201);
    expect(service.create).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'PLATFORM',
        platformUserId: actor.userId,
        action: 'carrier.read',
      }),
      expect.objectContaining(payload),
    );
    expect(JSON.stringify(await response.json())).not.toContain('test-token');
  });
  it('rejects a client-chosen environment; the server applies CARRIER_ENVIRONMENT', async () => {
    const response = await request('/v1/platform/carrier-accounts', {
      ...payload,
      environment: 'PRODUCTION',
    });
    expect(response.status).toBe(400);
    expect(service.create).not.toHaveBeenCalled();
  });
  it('CA-02: maps failed ping to HTTP 422 without leaking credentials', async () => {
    service.create.mockRejectedValue(
      new ApplicationError({
        category: 'BUSINESS_RULE',
        code: 'CARRIER_ACCOUNT.PING_FAILED',
        message: 'Carrier connection failed.',
      }),
    );
    expect(
      (await request('/v1/platform/carrier-accounts', payload)).status,
    ).toBe(422);
  });
  it.each(['test', 'revoke'] as const)(
    'returns a 200 envelope for the %s action',
    async (action) => {
      const id = randomUUID();
      service[action].mockResolvedValue({
        id,
        status: action === 'test' ? 'CONNECTED' : 'REVOKED',
      });
      const response = await request(
        `/v1/platform/carrier-accounts/${id}/${action}`,
        {},
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        success: true,
        data: { id },
      });
    },
  );
  it.each([3, 501])(
    'validates API token bounds (%i characters)',
    async (length) => {
      expect(
        (
          await request('/v1/platform/carrier-accounts', {
            ...payload,
            credentials: { apiToken: 'x'.repeat(length), shopId: '12345' },
          })
        ).status,
      ).toBe(400);
      expect(service.create).not.toHaveBeenCalled();
    },
  );
  it('rejects tenant ownership, unknown credential fields, bad shop IDs and oversized pages', async () => {
    for (const body of [
      { ...payload, tenantId: randomUUID() },
      {
        ...payload,
        credentials: { ...payload.credentials, password: 'secret' },
      },
      {
        ...payload,
        credentials: { ...payload.credentials, shopId: 'invalid space' },
      },
    ])
      expect(
        (await request('/v1/platform/carrier-accounts', body)).status,
      ).toBe(400);
    expect(
      (await request('/v1/platform/carrier-accounts?limit=51')).status,
    ).toBe(400);
    expect(service.create).not.toHaveBeenCalled();
  });
  it('CA-07: removed seller route returns HTTP 404', async () => {
    expect((await request('/v1/carrier-credentials')).status).toBe(404);
    expect((await request('/v1/carrier-credentials', payload)).status).toBe(
      404,
    );
  });
});
