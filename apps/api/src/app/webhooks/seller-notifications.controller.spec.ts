import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';

import { SellerNotificationService } from '@orca/fanout';
import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { ApplicationError } from '@orca/shared';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { SellerNotificationsController } from './seller-notifications.controller';

const actor: AuthPrincipal = {
  actorScope: 'TENANT',
  tenantId: randomUUID(),
  userId: randomUUID(),
  sessionId: randomUUID(),
  roles: ['SELLER_OWNER'],
  permissions: [],
  email: 'synthetic@example.test',
  fullName: 'Synthetic Owner',
  phone: null,
  avatarUrl: null,
};
describe('SellerNotificationsController HTTP contract', () => {
  let app: INestApplication, base: string;
  const notices = {
    refresh: jest.fn(),
    pending: jest.fn(),
    get: jest.fn(),
    claim: jest.fn(),
    outcome: jest.fn(),
  };
  const iam = { authenticate: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [SellerNotificationsController],
      providers: [
        { provide: SellerNotificationService, useValue: notices },
        { provide: IamService, useValue: iam },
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
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/seller-notifications`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(actor);
  });
  const req = (method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: {
        authorization: 'Bearer synthetic-test-token',
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  it('returns one success envelope with the authenticated tenant context', async () => {
    notices.refresh.mockResolvedValue({ captured: 1, hasMore: false });

    const response = await req('POST', '/refresh', { family: 'BILLING' });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { captured: 1, hasMore: false },
    });
    expect(notices.refresh).toHaveBeenCalledWith(
      {
        actorScope: 'TENANT',
        sellerUserId: actor.userId,
        tenantId: actor.tenantId,
        action: 'seller_notification.create',
      },
      'BILLING',
    );
  });
  it.each([
    ['POST', '/refresh', { family: 'BILLING', tenantId: randomUUID() }],
    ['POST', '/refresh', { family: 'OTHER' }],
    [
      'POST',
      `/${randomUUID()}/claim`,
      { claimRef: '------------------------------------' },
    ],
    [
      'POST',
      `/${randomUUID()}/outcome`,
      { claimRef: randomUUID(), status: 'PENDING' },
    ],
  ] as const)(
    'rejects invalid or extra client identity fields on %s %s',
    async (method, path, body) => {
      const response = await req(method, path, body);

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        success: false,
        error: { code: 'VALIDATION.INVALID_REQUEST' },
      });
      expect(notices.refresh).not.toHaveBeenCalled();
      expect(notices.claim).not.toHaveBeenCalled();
      expect(notices.outcome).not.toHaveBeenCalled();
    },
  );
  it('denies unauthenticated access', async () => {
    iam.authenticate.mockRejectedValue(
      new ApplicationError({
        category: 'AUTHENTICATION',
        code: 'AUTH.UNAUTHENTICATED',
        message: 'Authentication required.',
      }),
    );

    const response = await fetch(base + '?family=BILLING');

    expect(response.status).toBe(401);
    expect(notices.pending).not.toHaveBeenCalled();
  });
  it.each(['SELLER_STAFF', 'ORCA_ACCOUNTANT', 'ORCA_ADMIN'] as const)(
    'denies %s before notification reads',
    async (role) => {
      iam.authenticate.mockResolvedValue({
        ...actor,
        roles: [role],
        ...(role.startsWith('ORCA_')
          ? { actorScope: 'PLATFORM', tenantId: null }
          : {}),
      });

      const response = await req('GET', '?family=BILLING');

      expect(response.status).toBe(403);
      expect(notices.pending).not.toHaveBeenCalled();
    },
  );
  it('returns conflict safely without exposing a cause or recipient', async () => {
    notices.claim.mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'SELLER_NOTIFICATION.CLAIM_CONFLICT',
        message: 'Reload the delivery claim.',
        cause: new Error('synthetic internal evidence'),
      }),
    );

    const response = await req('POST', `/${randomUUID()}/claim`, {
      claimRef: randomUUID(),
    });
    const text = await response.text();

    expect(response.status).toBe(409);
    expect(text).toContain('SELLER_NOTIFICATION.CLAIM_CONFLICT');
    expect(text).not.toContain('synthetic internal evidence');
  });
  it('documents family, claim and outcome endpoints without business-command or tenant-input fields', () => {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );

    expect(
      doc.paths['/api/v1/seller-notifications/refresh']?.post,
    ).toBeDefined();
    expect(
      doc.components?.schemas?.['SellerNotificationClaimDto'],
    ).toMatchObject({
      properties: { claimRef: { type: 'string', format: 'uuid' } },
    });
    expect(
      JSON.stringify(doc.components?.schemas?.['SellerNotificationFamilyDto']),
    ).not.toContain('tenantId');
  });
});
