import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import {
  InventoryDigestDeliveryService,
  InventoryExpiryService,
  InventoryNotificationSettingsService,
} from '@smartchain/inventory';
import { ApplicationError } from '@smartchain/shared';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { InventoryDigestDeliveryController } from './inventory-digest-delivery.controller';
import { InventoryExpiryController } from './inventory-expiry.controller';
import {
  InventoryNotificationSettingsController,
  WarehouseInventoryNotificationSettingsController,
} from './inventory-notification-settings.controller';

const sellerId = '00000000-0000-4000-8000-000000000001';
const warehouseId = '00000000-0000-4000-8000-000000000002';
const digestId = '00000000-0000-4000-8000-000000000003';
const owner: AuthPrincipal = {
  userId: sellerId,
  tenantId: sellerId,
  sessionId: sellerId,
  actorScope: 'TENANT',
  email: 'synthetic@example.test',
  fullName: 'Synthetic seller',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};
const setting = {
  expectedVersion: 0,
  expiryEnabled: true,
  lowStockEnabled: false,
  channels: ['EMAIL'],
  emailRecipient: 'synthetic@example.test',
};
const settingsPath = '/inventory/notification-settings';
const digestPath = '/inventory/notification-digests';

describe('Sprint5 inventory notification HTTP contracts', () => {
  let app: INestApplication;
  let base: string;
  const iam = { authenticate: jest.fn() };
  const expiry = { list: jest.fn() };
  const settings = { get: jest.fn(), create: jest.fn(), update: jest.fn() };
  const delivery = { pending: jest.fn(), claim: jest.fn(), outcome: jest.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        InventoryExpiryController,
        InventoryNotificationSettingsController,
        WarehouseInventoryNotificationSettingsController,
        InventoryDigestDeliveryController,
      ],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: InventoryExpiryService, useValue: expiry },
        { provide: InventoryNotificationSettingsService, useValue: settings },
        { provide: InventoryDigestDeliveryService, useValue: delivery },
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
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1`;
  });
  afterAll(() => app.close());
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(owner);
    expiry.list.mockResolvedValue({
      items: [],
      pagination: { limit: 50, hasNext: false, nextCursor: null },
    });
    settings.get.mockResolvedValue({ version: 0, lowStockAvailable: false });
    settings.create.mockResolvedValue({ version: 1, lowStockAvailable: false });
    settings.update.mockResolvedValue({ version: 2, lowStockAvailable: false });
    delivery.pending.mockResolvedValue({ items: [] });
    delivery.claim.mockResolvedValue({
      id: digestId,
      status: 'CLAIMED',
      claimRef: 'execution_1',
    });
    delivery.outcome.mockResolvedValue({
      id: digestId,
      status: 'UNKNOWN',
      claimRef: 'execution_1',
    });
  });

  function request(
    route: string,
    method = 'GET',
    input?: unknown,
    authenticated = true,
  ) {
    return fetch(base + route, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(authenticated
          ? { authorization: 'Bearer synthetic-test-token' }
          : {}),
      },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
  }

  it('returns expiry pagination in meta and resolves seller scope from identity', async () => {
    const response = await request('/lots/near-expiry?limit=50');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: [],
      meta: { pagination: { limit: 50 } },
    });
    expect(expiry.list).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 50 }),
      {
        actorScope: 'TENANT',
        tenantId: sellerId,
        sellerUserId: sellerId,
        action: 'inventory.read',
      },
    );
  });
  it('allows expiry for an assigned manager and denies Ops and unassigned warehouses', async () => {
    iam.authenticate.mockResolvedValue({
      ...owner,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [warehouseId],
    });
    expect(
      (await request(`/lots/near-expiry?warehouseId=${warehouseId}`)).status,
    ).toBe(200);
    expect(expiry.list).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseId }),
      {
        actorScope: 'PLATFORM',
        platformUserId: sellerId,
        warehouseId,
        action: 'inventory.read',
      },
    );
    expect(
      (await request(`/lots/near-expiry?warehouseId=${digestId}`)).status,
    ).toBe(403);
    iam.authenticate.mockResolvedValue({
      ...owner,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['OPS_DISPATCHER'],
      warehouseIds: [warehouseId],
    });
    expect(
      (await request(`/lots/near-expiry?warehouseId=${warehouseId}`)).status,
    ).toBe(403);
    expect(expiry.list).toHaveBeenCalledTimes(1);
  });
  it.each([
    'limit=0',
    'limit=101',
    'warehouseId=invalid',
    'cursor=invalid',
    `search=${'a'.repeat(101)}`,
    `tenantId=${sellerId}`,
  ])(
    'rejects invalid expiry filter %s without invoking the service',
    async (query) => {
      const response = await request(`/lots/near-expiry?${query}`);

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        success: false,
        error: { code: 'VALIDATION.INVALID_REQUEST', statusCode: 400 },
      });
      expect(expiry.list).not.toHaveBeenCalled();
    },
  );
  it.each([
    ['/lots/near-expiry', 'GET', undefined],
    [settingsPath, 'GET', undefined],
    [settingsPath, 'POST', setting],
    [settingsPath, 'PUT', setting],
    [digestPath, 'GET', undefined],
    [`${digestPath}/${digestId}/claim`, 'POST', { claimRef: 'execution_1' }],
    [
      `${digestPath}/${digestId}/outcome`,
      'POST',
      { claimRef: 'execution_1', status: 'UNKNOWN' },
    ],
  ])(
    'requires authentication and denies Seller Staff for %s %s',
    async (route, method, input) => {
      const anonymous = await request(route, method, input, false);
      expect(anonymous.status).toBe(401);
      expect(await anonymous.json()).toMatchObject({
        success: false,
        error: { code: 'AUTH.UNAUTHENTICATED' },
      });

      iam.authenticate.mockResolvedValue({ ...owner, roles: ['SELLER_STAFF'] });
      const staff = await request(route, method, input);
      expect(staff.status).toBe(403);
      expect(await staff.json()).toMatchObject({
        success: false,
        error: { code: 'AUTH.FORBIDDEN' },
      });
      for (const service of [expiry, settings, delivery])
        for (const handler of Object.values(service))
          expect(handler).not.toHaveBeenCalled();
    },
  );
  it('reads, creates and updates settings with standard envelopes and action contexts', async () => {
    for (const [method, status, handler] of [
      ['GET', 200, 'get'],
      ['POST', 201, 'create'],
      ['PUT', 200, 'update'],
    ] as const) {
      const response = await request(
        settingsPath,
        method,
        method === 'GET' ? undefined : setting,
      );
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({
        success: true,
        data: { lowStockAvailable: false },
      });
      const context = {
        actorScope: 'TENANT',
        sellerUserId: sellerId,
        tenantId: sellerId,
        action: `stock_notification.${handler === 'get' ? 'read' : handler}`,
      };
      if (handler === 'get')
        expect(settings.get).toHaveBeenCalledWith(context, undefined);
      else
        expect(settings[handler]).toHaveBeenCalledWith(
          expect.objectContaining(setting),
          context,
        );
    }
  });
  it.each([
    { ...setting, expectedVersion: -1 },
    { ...setting, warningDays: 36501 },
    { ...setting, transitDays: 366 },
    { ...setting, channels: ['EMAIL', 'EMAIL'] },
    { ...setting, channels: ['SMS'] },
    { ...setting, emailRecipient: 'invalid' },
    { ...setting, lowStockAvailable: true },
  ])('rejects invalid notification setting %j', async (input) => {
    const response = await request(settingsPath, 'POST', input);

    expect(response.status).toBe(400);
    expect(settings.create).not.toHaveBeenCalled();
  });
  it('rejects seller selection of a foreign tenant', async () => {
    expect(
      (await request(`${settingsPath}?tenantId=${warehouseId}`)).status,
    ).toBe(403);
    expect(settings.get).not.toHaveBeenCalled();
  });
  it('checks live Ops warehouse assignment and route/body consistency', async () => {
    iam.authenticate.mockResolvedValue({
      ...owner,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['OPS_DISPATCHER'],
      warehouseIds: [warehouseId],
    });
    const route = `/warehouses/${warehouseId}${settingsPath}`;
    const response = await request(`${route}?tenantId=${sellerId}`);

    expect(response.status).toBe(200);
    expect(settings.get).toHaveBeenCalledWith(
      {
        actorScope: 'PLATFORM',
        platformUserId: sellerId,
        tenantId: sellerId,
        warehouseId,
        action: 'stock_notification.read',
      },
      sellerId,
    );
    expect(
      (
        await request(route, 'POST', {
          ...setting,
          tenantId: sellerId,
          warehouseId: digestId,
        })
      ).status,
    ).toBe(400);
    expect(settings.create).not.toHaveBeenCalled();
    iam.authenticate.mockResolvedValue({
      ...owner,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['OPS_DISPATCHER'],
      warehouseIds: [],
    });
    expect((await request(`${route}?tenantId=${sellerId}`)).status).toBe(403);
  });
  it('returns pending digests and accepts claim and outcome with HTTP 200', async () => {
    expect((await request(digestPath)).status).toBe(200);
    for (const [action, input] of [
      ['claim', { claimRef: 'execution_1' }],
      ['outcome', { claimRef: 'execution_1', status: 'UNKNOWN' }],
    ] as const) {
      const response = await request(
        `${digestPath}/${digestId}/${action}`,
        'POST',
        input,
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        success: true,
        data: { id: digestId, claimRef: 'execution_1' },
      });
      expect(delivery[action]).toHaveBeenCalledWith(digestId, input, {
        actorScope: 'TENANT',
        sellerUserId: sellerId,
        tenantId: sellerId,
        action: 'stock_notification.update',
      });
    }
  });
  it.each([
    ['claim', { claimRef: '' }],
    ['claim', { claimRef: 'with spaces' }],
    ['claim', { claimRef: 'x'.repeat(129) }],
    ['claim', { claimRef: 'execution_1', tenantId: sellerId }],
    ['outcome', { claimRef: 'execution_1', status: 'PENDING' }],
    [
      'outcome',
      {
        claimRef: 'execution_1',
        status: 'UNKNOWN',
        lastError: 'x'.repeat(501),
      },
    ],
  ])('validates digest %s payload %j', async (action, input) => {
    expect(
      (await request(`${digestPath}/${digestId}/${action}`, 'POST', input))
        .status,
    ).toBe(400);
    expect(delivery.claim).not.toHaveBeenCalled();
    expect(delivery.outcome).not.toHaveBeenCalled();
  });
  it('sanitizes the error envelope and preserves a typed claim conflict', async () => {
    delivery.claim.mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'INVENTORY.DIGEST_ALREADY_CLAIMED',
        message: 'Already claimed',
        cause: new Error('synthetic-internal-detail'),
      }),
    );
    const response = await request(`${digestPath}/${digestId}/claim`, 'POST', {
      claimRef: 'execution_1',
    });
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body).toMatchObject({
      success: false,
      error: { code: 'INVENTORY.DIGEST_ALREADY_CLAIMED', statusCode: 409 },
    });
    expect(JSON.stringify(body)).not.toContain('synthetic-internal-detail');
  });
});
