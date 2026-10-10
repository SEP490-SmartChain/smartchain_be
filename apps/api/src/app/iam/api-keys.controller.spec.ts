import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import {
  ApiKeyManagementService,
  AuthGuard,
  IamService,
  apiKeyAlreadyRevoked,
  apiKeyNotFound,
  type ApiKeySummary,
  type AuthPrincipal,
} from '@smartchain/iam';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ApiKeysController } from './api-keys.controller';

const sellerOwner: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  actorScope: 'TENANT',
  email: 'owner@example.test',
  fullName: 'Seller Owner',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};
const summary: ApiKeySummary = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Odoo Production',
  keyPrefix: '0123456789abcdef',
  scopes: ['catalog:write'],
  status: 'ACTIVE',
  createdAt: new Date('2026-09-24T03:00:00.000Z'),
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
};
const RAW_KEY = `sck_0123456789abcdef_${'A'.repeat(43)}`;
const validCreate = { name: 'Odoo Production', scopes: ['catalog:write'] };

describe('ApiKeysController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const apiKeys = {
    issueKey: jest.fn(),
    listKeys: jest.fn(),
    revokeKey: jest.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ApiKeysController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: ApiKeyManagementService, useValue: apiKeys },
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
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/iam/api-keys`;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(sellerOwner);
    apiKeys.issueKey.mockResolvedValue({ apiKey: summary, rawKey: RAW_KEY });
    apiKeys.listKeys.mockResolvedValue({
      items: [summary],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    apiKeys.revokeKey.mockResolvedValue({
      ...summary,
      status: 'REVOKED',
      revokedAt: new Date('2026-09-25T00:00:00.000Z'),
    });
  });

  const authorization = { authorization: 'Bearer access-token' };

  function post(path: string, body: unknown): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { ...authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  describe('POST /v1/iam/api-keys', () => {
    it('returns the raw key once with no-store and never the hash', async () => {
      const response = await post('', { ...validCreate, expiresInDays: 90 });
      const body = await response.json();

      expect(response.status).toBe(201);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(body).toMatchObject({
        success: true,
        data: {
          rawKey: RAW_KEY,
          apiKey: {
            id: summary.id,
            keyPrefix: summary.keyPrefix,
            status: 'ACTIVE',
          },
        },
      });
      expect(JSON.stringify(body)).not.toContain('keyHash');
      expect(apiKeys.issueKey).toHaveBeenCalledWith(sellerOwner, {
        name: 'Odoo Production',
        scopes: ['catalog:write'],
        expiresInDays: 90,
      });
    });

    it('trims the key name before issuing', async () => {
      await post('', { ...validCreate, name: '  Website  ' });

      expect(apiKeys.issueKey).toHaveBeenCalledWith(
        sellerOwner,
        expect.objectContaining({ name: 'Website' }),
      );
    });

    it.each([
      ['name has 2 characters', { ...validCreate, name: 'ab' }],
      ['name has 101 characters', { ...validCreate, name: 'x'.repeat(101) }],
      ['name is blank', { ...validCreate, name: '    ' }],
      ['scopes is empty', { ...validCreate, scopes: [] }],
      [
        'scopes repeats a scope',
        { ...validCreate, scopes: ['catalog:write', 'catalog:write'] },
      ],
      [
        'scopes has an unknown scope',
        { ...validCreate, scopes: ['orders:admin'] },
      ],
      [
        'expiresInDays is not an allowed value',
        { ...validCreate, expiresInDays: 7 },
      ],
      [
        'the body names a tenant',
        { ...validCreate, tenantId: sellerOwner.tenantId },
      ],
    ])('rejects with 400 when %s', async (_case, body) => {
      const response = await post('', body);
      const payload = await response.json();

      expect(response.status).toBe(400);
      expect(payload).toMatchObject({
        success: false,
        error: { code: 'VALIDATION.INVALID_REQUEST', statusCode: 400 },
      });
      expect(apiKeys.issueKey).not.toHaveBeenCalled();
    });

    it('rejects requests without a Bearer token with 401', async () => {
      const response = await fetch(baseUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(validCreate),
      });

      expect(response.status).toBe(401);
      expect(apiKeys.issueKey).not.toHaveBeenCalled();
    });

    it.each(['SELLER_STAFF', 'TENANT_ADMIN'] as const)(
      'rejects the %s role with 403',
      async (role) => {
        iam.authenticate.mockResolvedValue({ ...sellerOwner, roles: [role] });

        const response = await post('', validCreate);
        const payload = await response.json();

        expect(response.status).toBe(403);
        expect(payload).toMatchObject({ error: { code: 'AUTH.FORBIDDEN' } });
        expect(apiKeys.issueKey).not.toHaveBeenCalled();
      },
    );
  });

  describe('GET /v1/iam/api-keys', () => {
    it('returns keys with pagination in meta', async () => {
      const response = await fetch(`${baseUrl}?limit=10`, {
        headers: authorization,
      });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: [{ id: summary.id, name: 'Odoo Production' }],
        meta: { pagination: { limit: 20, hasNext: false, nextCursor: null } },
      });
      expect(JSON.stringify(body)).not.toContain('keyHash');
      expect(apiKeys.listKeys).toHaveBeenCalledWith(
        sellerOwner,
        expect.objectContaining({ limit: 10 }),
      );
    });

    it('denies SELLER_STAFF before listing masked keys', async () => {
      iam.authenticate.mockResolvedValue({
        ...sellerOwner,
        roles: ['SELLER_STAFF'],
      });

      const response = await fetch(baseUrl, { headers: authorization });

      expect(response.status).toBe(403);
      expect(apiKeys.listKeys).not.toHaveBeenCalled();
    });

    it.each([
      ['cursor is not a UUID', '?cursor=abc'],
      ['limit exceeds 50', '?limit=51'],
    ])('rejects with 400 when %s', async (_case, query) => {
      const response = await fetch(`${baseUrl}${query}`, {
        headers: authorization,
      });

      expect(response.status).toBe(400);
      expect(apiKeys.listKeys).not.toHaveBeenCalled();
    });
  });

  describe('POST /v1/iam/api-keys/:id/revoke', () => {
    it('returns the revoked key', async () => {
      const response = await post(`/${summary.id}/revoke`, {});
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        data: { id: summary.id, status: 'REVOKED' },
      });
      expect(apiKeys.revokeKey).toHaveBeenCalledWith(sellerOwner, summary.id);
    });

    it('denies SELLER_STAFF before revoking a key', async () => {
      iam.authenticate.mockResolvedValue({
        ...sellerOwner,
        roles: ['SELLER_STAFF'],
      });

      const response = await post(`/${summary.id}/revoke`, {});

      expect(response.status).toBe(403);
      expect(apiKeys.revokeKey).not.toHaveBeenCalled();
    });

    it('rejects with 400 when the id is not a UUID', async () => {
      const response = await post('/not-a-uuid/revoke', {});

      expect(response.status).toBe(400);
      expect(apiKeys.revokeKey).not.toHaveBeenCalled();
    });

    it.each([
      ['IAM.API_KEY_NOT_FOUND', apiKeyNotFound(summary.id), 404],
      ['IAM.API_KEY_ALREADY_REVOKED', apiKeyAlreadyRevoked(summary.id), 409],
    ])('maps %s to its status', async (code, error, status) => {
      apiKeys.revokeKey.mockRejectedValue(error);

      const response = await post(`/${summary.id}/revoke`, {});
      const body = await response.json();

      expect(response.status).toBe(status);
      expect(body).toMatchObject({
        success: false,
        error: { code, statusCode: status },
      });
    });
  });

  it('publishes every status code and query parameter in OpenAPI', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('SmartChain').build(),
    );
    const collection = document.paths['/api/v1/iam/api-keys'];
    const revoke = document.paths['/api/v1/iam/api-keys/{id}/revoke']?.post;

    expect(Object.keys(collection?.post?.responses ?? {}).sort()).toEqual([
      '201',
      '400',
      '401',
      '403',
    ]);
    expect(Object.keys(collection?.get?.responses ?? {}).sort()).toEqual([
      '200',
      '400',
      '401',
      '403',
    ]);
    expect(Object.keys(revoke?.responses ?? {}).sort()).toEqual([
      '200',
      '400',
      '401',
      '403',
      '404',
      '409',
    ]);
    const parameterNames = (collection?.get?.parameters ?? []).map(
      (parameter) => (parameter as { name: string }).name,
    );
    expect(parameterNames.sort()).toEqual(['cursor', 'limit']);
  });
});
