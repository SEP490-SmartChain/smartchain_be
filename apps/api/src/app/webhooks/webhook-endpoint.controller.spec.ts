import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import {
  WebhookEndpointService,
  type WebhookEndpointResponseDto,
  type WebhookTestResponseDto,
} from '@smartchain/fanout';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import { ApplicationError } from '@smartchain/shared';

import { TransformInterceptor } from '../common/http/transform.interceptor';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { WebhookEndpointController } from './webhook-endpoint.controller';

// ─── Shared test fixtures ─────────────────────────────────────────────────────

const TENANT_ID = 'f8ad5540-400f-4110-829d-cbf8085ef7d4';
const WEBHOOK_ID = 'b4e87534-331f-4234-a3ab-0fe18c41072c';
const NON_EXISTENT_ID = '00000000-0000-4000-8000-000000000099';

/** Authenticated TENANT_ADMIN principal resolved by the guard */
const admin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: TENANT_ID,
  sessionId: 'test-session',
  actorScope: 'TENANT',
  email: 'admin@example.test',
  fullName: 'Admin',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};

const webhookResponse: WebhookEndpointResponseDto = {
  id: WEBHOOK_ID,
  tenantId: TENANT_ID,
  url: 'https://erp.example.com/webhooks/smartchain',
  maskedSecret: 'whsec_****Pjzo',
  hasSecret: true,
  eventTypes: ['order.ingested', 'order.routed'],
  isActive: true,
  status: 'UNVERIFIED',
  lastPingAt: null,
  lastPingMessage: null,
  createdAt: new Date('2026-09-12T00:00:00Z'),
  updatedAt: new Date('2026-09-12T00:00:00Z'),
};

const testPingSuccess: WebhookTestResponseDto = {
  success: true,
  statusCode: 200,
  responseTimeMs: 45,
  message: 'Webhook endpoint responded successfully',
};

// ─── Test suite ───────────────────────────────────────────────────────────────

describe('WebhookEndpointController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;

  /** Mock of WebhookEndpointService */
  const svc = {
    create: jest.fn(),
    findAll: jest.fn(),
    findById: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    rotateSecret: jest.fn(),
    testPing: jest.fn(),
  };

  /** Minimal IamService mock — AuthGuard only calls authenticate() */
  const iam = {
    authenticate: jest.fn(),
  };

  // ── App bootstrap ─────────────────────────────────────────────────────────────
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [WebhookEndpointController],
      providers: [
        { provide: WebhookEndpointService, useValue: svc },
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
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/webhooks`;
  });

  afterAll(() => app.close());

  beforeEach(() => {
    jest.resetAllMocks();
    // Default: any Bearer token resolves to TENANT_ADMIN principal
    iam.authenticate.mockResolvedValue(admin);
  });

  // ── Helper ─────────────────────────────────────────────────────────────────────
  const AUTH = { authorization: 'Bearer admin-token' };

  async function req(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...AUTH, ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 1.  Auth guard
  // ─────────────────────────────────────────────────────────────────────────────

  it('returns 401 when no Authorization header is provided', async () => {
    iam.authenticate.mockRejectedValue(
      new ApplicationError({
        category: 'AUTHENTICATION',
        code: 'AUTH.INVALID_CREDENTIALS',
        message: 'Unauthorized',
      }),
    );
    const res = await fetch(baseUrl); // no Auth header
    expect(res.status).toBe(401);
    expect((await res.json()) as any).toMatchObject({ success: false });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 2.  POST /v1/webhooks  – Create
  // ─────────────────────────────────────────────────────────────────────────────

  it('creates a webhook and returns 201 with success envelope', async () => {
    svc.create.mockResolvedValue(webhookResponse);
    const res = await req('POST', '', {
      url: 'https://erp.example.com/webhooks/smartchain',
      eventTypes: ['order.ingested'],
      isActive: true,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      success: true,
      data: { id: WEBHOOK_ID, tenantId: TENANT_ID },
    });
  });

  it('returns 400 when url is missing', async () => {
    const res = await req('POST', '', { eventTypes: ['order.ingested'] });
    expect(res.status).toBe(400);
    expect(svc.create).not.toHaveBeenCalled();
  });

  it('returns 400 when eventTypes is empty', async () => {
    const res = await req('POST', '', {
      url: 'https://erp.example.com/webhooks/smartchain',
      eventTypes: [],
    });
    expect(res.status).toBe(400);
    expect(svc.create).not.toHaveBeenCalled();
  });

  it('returns 400 when secret format is invalid', async () => {
    const res = await req('POST', '', {
      url: 'https://erp.example.com/webhooks/smartchain',
      eventTypes: ['order.ingested'],
      secret: 'bad-secret',
    });
    expect(res.status).toBe(400);
    expect(svc.create).not.toHaveBeenCalled();
  });

  it('returns 400 when unknown fields are sent (whitelist mode)', async () => {
    const res = await req('POST', '', {
      url: 'https://erp.example.com/webhooks/smartchain',
      eventTypes: ['order.ingested'],
      unknownField: 'x',
    });
    expect(res.status).toBe(400);
    expect(svc.create).not.toHaveBeenCalled();
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 3.  GET /v1/webhooks  – List
  // ─────────────────────────────────────────────────────────────────────────────

  it('returns 200 with array envelope for GET list', async () => {
    svc.findAll.mockResolvedValue([webhookResponse]);
    const res = await req('GET', '');
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ success: true, data: expect.any(Array) });
    expect(body.data).toHaveLength(1);
  });

  it('returns Cache-Control: no-store on list', async () => {
    svc.findAll.mockResolvedValue([]);
    const res = await req('GET', '');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('passes includeInactive=true to the service', async () => {
    svc.findAll.mockResolvedValue([]);
    await req('GET', '?includeInactive=true');
    expect(svc.findAll).toHaveBeenCalledWith(TENANT_ID, true);
  });

  it('rejects invalid includeInactive query values like banana with 400 Bad Request', async () => {
    const res = await req('GET', '?includeInactive=banana');
    expect(res.status).toBe(400);
    expect(svc.findAll).not.toHaveBeenCalled();
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 4.  GET /v1/webhooks/:id  – Get by ID
  // ─────────────────────────────────────────────────────────────────────────────

  it('returns 200 with webhook detail for a valid ID', async () => {
    svc.findById.mockResolvedValue(webhookResponse);
    const res = await req('GET', `/${WEBHOOK_ID}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data.id).toBe(WEBHOOK_ID);
    expect(svc.findById).toHaveBeenCalledWith(TENANT_ID, WEBHOOK_ID);
  });

  it('returns 400 when ID is not a valid UUID', async () => {
    const res = await req('GET', '/invalid-uuid');
    expect(res.status).toBe(400);
    expect(svc.findById).not.toHaveBeenCalled();
  });

  it('returns 404 when the service throws WEBHOOK.NOT_FOUND', async () => {
    svc.findById.mockRejectedValue(
      new ApplicationError({
        category: 'NOT_FOUND',
        code: 'WEBHOOK.NOT_FOUND',
        message: 'not found',
      }),
    );
    const res = await req('GET', `/${NON_EXISTENT_ID}`);
    expect(res.status).toBe(404);
    expect((await res.json()) as any).toMatchObject({
      success: false,
      error: { code: 'WEBHOOK.NOT_FOUND' },
    });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 5.  PATCH /v1/webhooks/:id  – Update
  // ─────────────────────────────────────────────────────────────────────────────

  it('returns 200 with updated webhook on valid PATCH', async () => {
    svc.update.mockResolvedValue({ ...webhookResponse, isActive: false });
    const res = await req('PATCH', `/${WEBHOOK_ID}`, { isActive: false });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data.isActive).toBe(false);
  });

  it('returns 400 when PATCH targets an invalid UUID', async () => {
    const res = await req('PATCH', '/not-a-uuid', { isActive: false });
    expect(res.status).toBe(400);
    expect(svc.update).not.toHaveBeenCalled();
  });

  it('returns 404 when updating a non-existent webhook', async () => {
    svc.update.mockRejectedValue(
      new ApplicationError({
        category: 'NOT_FOUND',
        code: 'WEBHOOK.NOT_FOUND',
        message: 'not found',
      }),
    );
    const res = await req('PATCH', `/${NON_EXISTENT_ID}`, { isActive: false });
    expect(res.status).toBe(404);
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 6.  DELETE /v1/webhooks/:id  – Delete
  // ─────────────────────────────────────────────────────────────────────────────

  it('returns 200 envelope with data null on successful DELETE', async () => {
    svc.delete.mockResolvedValue(undefined);
    const res = await req('DELETE', `/${WEBHOOK_ID}`);
    expect(res.status).toBe(200);
    expect((await res.json()) as any).toMatchObject({
      success: true,
      data: null,
    });
    expect(svc.delete).toHaveBeenCalledWith(
      TENANT_ID,
      WEBHOOK_ID,
      admin.userId,
    );
  });

  it('returns 400 when DELETE targets an invalid UUID', async () => {
    const res = await req('DELETE', '/invalid-uuid');
    expect(res.status).toBe(400);
    expect(svc.delete).not.toHaveBeenCalled();
  });

  it('returns 404 when deleting a non-existent webhook', async () => {
    svc.delete.mockRejectedValue(
      new ApplicationError({
        category: 'NOT_FOUND',
        code: 'WEBHOOK.NOT_FOUND',
        message: 'not found',
      }),
    );
    const res = await req('DELETE', `/${NON_EXISTENT_ID}`);
    expect(res.status).toBe(404);
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 7.  POST /v1/webhooks/:id/test  – Ping Test
  // ─────────────────────────────────────────────────────────────────────────────

  it('returns 200 with success=true when test ping succeeds', async () => {
    svc.testPing.mockResolvedValue(testPingSuccess);
    const res = await req('POST', `/${WEBHOOK_ID}/test`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      success: true,
      data: {
        success: true,
        statusCode: 200,
        responseTimeMs: expect.any(Number),
      },
    });
    expect(svc.testPing).toHaveBeenCalledWith(TENANT_ID, WEBHOOK_ID);
  });

  it('returns 200 with success=false when the endpoint returns 5xx', async () => {
    svc.testPing.mockResolvedValue({
      success: false,
      statusCode: 503,
      responseTimeMs: 800,
      error: 'Endpoint returned HTTP 503',
      message: 'Webhook endpoint returned an error status',
    });
    const res = await req('POST', `/${WEBHOOK_ID}/test`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data.success).toBe(false);
  });

  it('returns 200 with success=false on connection timeout', async () => {
    svc.testPing.mockResolvedValue({
      success: false,
      responseTimeMs: 5001,
      error: 'Request timed out after 5 seconds',
      message: 'Failed to connect to webhook endpoint',
    });
    const res = await req('POST', `/${WEBHOOK_ID}/test`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.data.success).toBe(false);
    expect(body.data.error).toBe('Request timed out after 5 seconds');
  });

  it('returns 400 when test ping targets an invalid UUID', async () => {
    const res = await req('POST', '/not-a-valid-uuid/test');
    expect(res.status).toBe(400);
    expect(svc.testPing).not.toHaveBeenCalled();
  });

  it('returns 404 when test ping targets a non-existent webhook', async () => {
    svc.testPing.mockRejectedValue(
      new ApplicationError({
        category: 'NOT_FOUND',
        code: 'WEBHOOK.NOT_FOUND',
        message: 'not found',
      }),
    );
    const res = await req('POST', `/${NON_EXISTENT_ID}/test`);
    expect(res.status).toBe(404);
    expect((await res.json()) as any).toMatchObject({
      success: false,
      error: { code: 'WEBHOOK.NOT_FOUND' },
    });
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // 8.  Security: raw secret NEVER exposed in responses
  // ─────────────────────────────────────────────────────────────────────────────

  it('returns the plaintext secret once on create', async () => {
    const RAW = 'whsec_SuperSecretRawKey1234567890abcdef';
    svc.create.mockResolvedValue({
      ...webhookResponse,
      secret: RAW,
      maskedSecret: 'whsec_****cdef',
    });
    const res = await req('POST', '', {
      url: 'https://erp.example.com/webhooks/smartchain',
      eventTypes: ['order.ingested'],
    });
    const body = (await res.json()) as any;
    expect(body.data.secret).toBe(RAW);
    expect(svc.create).toHaveBeenCalledWith(
      TENANT_ID,
      expect.objectContaining({ eventTypes: ['order.ingested'] }),
      admin.userId,
    );
  });

  it('does not return the plaintext secret on GET', async () => {
    const RAW = 'whsec_SuperSecretRawKey1234567890abcdef';
    svc.findById.mockResolvedValue({ ...webhookResponse });
    const res = await req('GET', `/${WEBHOOK_ID}`);
    const body = (await res.json()) as any;
    expect(JSON.stringify(body)).not.toContain(RAW);
    expect(body.data.secret).toBeUndefined();
  });

  it('returns 400 when eventTypes is not a Report 3 topic', async () => {
    const res = await req('POST', '', {
      url: 'https://erp.example.com/webhooks/smartchain',
      eventTypes: ['order.created'],
    });
    expect(res.status).toBe(400);
    expect(svc.create).not.toHaveBeenCalled();
  });

  it.each([
    ['SELLER_STAFF', ['SELLER_STAFF']],
    ['legacy TENANT_ADMIN', ['TENANT_ADMIN']],
    ['legacy DISPATCHER', ['DISPATCHER']],
    ['legacy ACCOUNTANT', ['ACCOUNTANT']],
    ['platform ORCA_ADMIN', ['ORCA_ADMIN']],
    ['mixed scope roles', ['SELLER_OWNER', 'ORCA_ADMIN']],
  ])('returns 403 when the caller has %s', async (_label, roles) => {
    iam.authenticate.mockResolvedValue({
      ...admin,
      roles,
    });
    const res = await req('GET', '');
    expect(res.status).toBe(403);
    expect(svc.findAll).not.toHaveBeenCalled();
  });

  it('returns 403 when tenant context is missing', async () => {
    iam.authenticate.mockResolvedValue({
      ...admin,
      tenantId: null,
    });
    const res = await req('GET', '');
    expect(res.status).toBe(403);
    expect(svc.findAll).not.toHaveBeenCalled();
  });

  it('returns the new secret once on rotate', async () => {
    const RAW = 'whsec_rotatedsecretkey0123456789abcdefg';
    svc.rotateSecret.mockResolvedValue({
      ...webhookResponse,
      secret: RAW,
    });
    const res = await req('POST', `/${WEBHOOK_ID}/rotate`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data.secret).toBe(RAW);
    expect(svc.rotateSecret).toHaveBeenCalledWith(
      TENANT_ID,
      WEBHOOK_ID,
      admin.userId,
    );
  });
});
