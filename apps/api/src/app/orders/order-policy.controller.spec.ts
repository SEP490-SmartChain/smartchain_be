import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { OrderPolicyService } from '@orca/orders';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { OrderPolicyController } from './order-policy.controller';

describe('OrderPolicyController dispatch policy HTTP contract', () => {
  let app: INestApplication;
  let url: string;
  const tenantId = randomUUID();
  const owner: AuthPrincipal = {
    userId: randomUUID(),
    sessionId: randomUUID(),
    tenantId,
    actorScope: 'TENANT',
    roles: ['SELLER_OWNER'],
    permissions: [],
    warehouseIds: [],
    serviceStatus: 'ACTIVE',
    email: 'owner@orca.test',
    fullName: 'Owner',
    phone: null,
    avatarUrl: null,
  };
  const iam = { authenticate: jest.fn() };
  const lifecycle = {
    policy: jest.fn(),
    savePolicy: jest.fn(),
    dispatchPolicy: jest.fn(),
    saveDispatchPolicy: jest.fn(),
    transition: jest.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [OrderPolicyController],
      providers: [
        { provide: OrderPolicyService, useValue: lifecycle },
        { provide: IamService, useValue: iam },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
        I18nMessageService,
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
    url = await app.getUrl();
  });

  afterAll(async () => app.close());

  beforeEach(() => {
    jest.clearAllMocks();
    iam.authenticate.mockResolvedValue(owner);
  });

  function req(method: 'GET' | 'PUT', body?: unknown) {
    return fetch(`${url}/v1/orders/policy/dispatch`, {
      method,
      headers: {
        authorization: 'Bearer fixture',
        'content-type': 'application/json',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  it('lets SELLER_OWNER read and update own dispatch policy and validates DTO strictly', async () => {
    lifecycle.dispatchPolicy.mockResolvedValue({
      autoConfirm: true,
      version: 1,
    });
    const getRes = await req('GET');
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toMatchObject({
      success: true,
      data: { autoConfirm: true, version: 1 },
    });

    lifecycle.saveDispatchPolicy.mockResolvedValue({
      autoConfirm: false,
      version: 2,
    });
    const putRes = await req('PUT', { autoConfirm: false, expectedVersion: 1 });
    expect(putRes.status).toBe(200);
    expect(await putRes.json()).toMatchObject({
      success: true,
      data: { autoConfirm: false, version: 2 },
    });
    expect(lifecycle.saveDispatchPolicy).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'TENANT',
        tenantId,
        action: 'order_policy.update',
      }),
      { autoConfirm: false, expectedVersion: 1 },
    );

    expect(
      (await req('PUT', { autoConfirm: 'false', expectedVersion: 1 })).status,
    ).toBe(400);
    expect(
      (
        await req('PUT', {
          autoConfirm: false,
          expectedVersion: 0,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await req('PUT', {
          autoConfirm: false,
          expectedVersion: 1,
          tenantId: randomUUID(),
        })
      ).status,
    ).toBe(400);
  });

  it.each(['SELLER_STAFF', 'ORCA_ADMIN', 'OPS_DISPATCHER'])(
    'denies dispatch policy access to %s',
    async (role) => {
      iam.authenticate.mockResolvedValue({
        ...owner,
        roles: [role],
        actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
        tenantId: role.startsWith('SELLER') ? tenantId : null,
      });
      expect((await req('GET')).status).toBe(403);
      expect(
        (await req('PUT', { autoConfirm: false, expectedVersion: 1 })).status,
      ).toBe(403);
      expect(lifecycle.dispatchPolicy).not.toHaveBeenCalled();
      expect(lifecycle.saveDispatchPolicy).not.toHaveBeenCalled();
    },
  );
});
