import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { CatalogService, type ProductSyncResult } from '@smartchain/catalog';
import {
  ApiKeyAuthService,
  AuthGuard,
  IamService,
  type ApiKeyPrincipal,
} from '@smartchain/iam';
import { ApplicationError } from '@smartchain/shared';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ProductSyncController } from './product-sync.controller';

const RAW_KEY = `sck_0123456789abcdef_${'A'.repeat(43)}`;
const client: ApiKeyPrincipal = {
  apiKeyId: '00000000-0000-4000-8000-0000000000a1',
  tenantId: '00000000-0000-4000-8000-000000000002',
  scopes: ['catalog:write'],
};
const validItem = {
  sku: 'SKU-ELEC-001',
  name: 'Tai nghe Bluetooth',
  weightG: 250,
  lengthCm: 15,
  widthCm: 10.5,
  heightCm: 5.25,
  declaredValue: 450000,
};
const result: ProductSyncResult = {
  created: 1,
  updated: 0,
  unchanged: 0,
  items: [
    {
      sku: 'SKU-ELEC-001',
      id: '00000000-0000-4000-8000-000000000010',
      status: 'CREATED',
    },
  ],
};

function authError(
  category: 'AUTHENTICATION' | 'AUTHORIZATION',
  code: string,
): ApplicationError {
  return new ApplicationError({ category, code, message: code });
}

describe('ProductSyncController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const apiKeys = { authenticate: jest.fn() };
  const catalog = { syncProducts: jest.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ProductSyncController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: ApiKeyAuthService, useValue: apiKeys },
        { provide: CatalogService, useValue: catalog },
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
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api`;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    apiKeys.authenticate.mockResolvedValue(client);
    catalog.syncProducts.mockResolvedValue(result);
  });

  function sync(
    body: unknown,
    headers: Record<string, string> = { 'x-api-key': RAW_KEY },
  ): Promise<Response> {
    return fetch(`${baseUrl}/v1/ingest/products`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('returns the per-SKU outcome in the success envelope for the key owner tenant', async () => {
    const response = await sync({ items: [validItem] });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: result,
      meta: { path: '/api/v1/ingest/products' },
    });
    expect(apiKeys.authenticate).toHaveBeenCalledWith(RAW_KEY, [
      'catalog:write',
    ]);
    expect(catalog.syncProducts).toHaveBeenCalledWith(client.tenantId, [
      expect.objectContaining(validItem),
    ]);
    expect(iam.authenticate).not.toHaveBeenCalled();
  });

  it('trims the SKU code and name before they reach the catalog', async () => {
    await sync({
      items: [{ ...validItem, sku: '  SKU-ELEC-001 ', name: ' Tai nghe ' }],
    });

    expect(catalog.syncProducts).toHaveBeenCalledWith(client.tenantId, [
      expect.objectContaining({ sku: 'SKU-ELEC-001', name: 'Tai nghe' }),
    ]);
  });

  it('accepts a full batch of 100 SKUs with optional flags and a cleared hazmat code', async () => {
    const items = Array.from({ length: 100 }, (_, index) => ({
      ...validItem,
      sku: `SKU-${index}`,
      isActive: false,
      isFragile: true,
      containsLiquid: false,
      containsBattery: true,
      isMagnetic: false,
      isDangerousGoods: false,
      dangerousGoodsCode: null,
    }));

    const response = await sync({ items });

    expect(response.status).toBe(200);
    expect(catalog.syncProducts).toHaveBeenCalledWith(
      client.tenantId,
      expect.arrayContaining([
        expect.objectContaining({ sku: 'SKU-99', dangerousGoodsCode: null }),
      ]),
    );
  });

  it.each([
    ['items is missing', {}],
    ['items is not a list', { items: validItem }],
    ['items is empty', { items: [] }],
    [
      'the batch has more than 100 SKUs',
      {
        items: Array.from({ length: 101 }, (_, index) => ({
          ...validItem,
          sku: `SKU-${index}`,
        })),
      },
    ],
    [
      'two rows share a SKU code',
      { items: [validItem, { ...validItem, weightG: 300 }] },
    ],
    ['a row is not an object', { items: ['SKU-ELEC-001'] }],
    [
      'the body names a tenant',
      { tenantId: client.tenantId, items: [validItem] },
    ],
    ['a row names a tenant', { items: [{ ...validItem, tenantId: 'x' }] }],
    ['sku is missing', { items: [{ ...validItem, sku: undefined }] }],
    ['sku is blank', { items: [{ ...validItem, sku: '   ' }] }],
    ['sku contains whitespace', { items: [{ ...validItem, sku: 'SKU 001' }] }],
    [
      'sku exceeds 100 characters',
      { items: [{ ...validItem, sku: 'S'.repeat(101) }] },
    ],
    ['name is blank', { items: [{ ...validItem, name: ' ' }] }],
    [
      'name exceeds 255 characters',
      { items: [{ ...validItem, name: 'x'.repeat(256) }] },
    ],
    ['weightG is zero', { items: [{ ...validItem, weightG: 0 }] }],
    ['weightG exceeds 100 kg', { items: [{ ...validItem, weightG: 100_001 }] }],
    ['weightG is fractional', { items: [{ ...validItem, weightG: 1.5 }] }],
    [
      'lengthCm has three decimals',
      { items: [{ ...validItem, lengthCm: 1.234 }] },
    ],
    ['widthCm exceeds 200 cm', { items: [{ ...validItem, widthCm: 200.01 }] }],
    ['heightCm is a string', { items: [{ ...validItem, heightCm: '5' }] }],
    [
      'declaredValue is negative',
      { items: [{ ...validItem, declaredValue: -1 }] },
    ],
    ['isActive is null', { items: [{ ...validItem, isActive: null }] }],
    [
      'isFragile is not a boolean',
      { items: [{ ...validItem, isFragile: 'yes' }] },
    ],
    [
      'dangerousGoodsCode exceeds 50 characters',
      { items: [{ ...validItem, dangerousGoodsCode: 'U'.repeat(51) }] },
    ],
  ])('rejects the whole batch with 400 when %s', async (_case, body) => {
    const response = await sync(body);
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(payload).toMatchObject({
      success: false,
      error: { code: 'VALIDATION.INVALID_REQUEST', statusCode: 400 },
    });
    expect(catalog.syncProducts).not.toHaveBeenCalled();
  });

  it('names the failing row and field in the validation details', async () => {
    const response = await sync({
      items: [validItem, { ...validItem, sku: 'SKU-2', weightG: 0 }],
    });
    const payload = (await response.json()) as {
      error: { details: { messages: string[] } };
    };

    expect(payload.error.details.messages).toEqual([
      expect.stringMatching(/^items\.1\.weightG: /),
    ]);
  });

  it('rejects a body over the JSON size limit with 413 instead of a server error', async () => {
    const response = await sync({
      items: [{ ...validItem, name: 'x'.repeat(150_000) }],
    });
    const payload = await response.json();

    expect(response.status).toBe(413);
    expect(payload).toMatchObject({
      success: false,
      error: {
        code: 'VALIDATION.PAYLOAD_TOO_LARGE',
        statusCode: 413,
        details: { limitBytes: 102_400 },
      },
    });
    expect(apiKeys.authenticate).not.toHaveBeenCalled();
    expect(catalog.syncProducts).not.toHaveBeenCalled();
  });

  it('tells the ERP when to retry once the tenant sync quota is spent', async () => {
    catalog.syncProducts.mockRejectedValue(
      new ApplicationError({
        category: 'RATE_LIMIT',
        code: 'CATALOG.SYNC_RATE_LIMITED',
        message: 'Too many catalog sync requests.',
        messageKey: 'catalog.syncRateLimited',
        details: { retryAfter: 23 },
      }),
    );

    const response = await sync({ items: [validItem] });
    const payload = await response.json();

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('23');
    expect(payload).toMatchObject({
      success: false,
      error: {
        code: 'CATALOG.SYNC_RATE_LIMITED',
        statusCode: 429,
        details: { retryAfter: 23 },
      },
    });
  });

  it('rejects a Bearer token without an API key with 401 before any lookup', async () => {
    const response = await sync(
      { items: [validItem] },
      { authorization: 'Bearer access-token' },
    );
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload).toMatchObject({
      success: false,
      error: { code: 'AUTH.UNAUTHENTICATED', statusCode: 401 },
    });
    expect(apiKeys.authenticate).not.toHaveBeenCalled();
    expect(iam.authenticate).not.toHaveBeenCalled();
    expect(catalog.syncProducts).not.toHaveBeenCalled();
  });

  it.each([
    ['an invalid key', 'AUTHENTICATION', 'AUTH.UNAUTHENTICATED', 401],
    ['a key without catalog:write', 'AUTHORIZATION', 'AUTH.FORBIDDEN', 403],
    ['a suspended workspace', 'AUTHORIZATION', 'AUTH.ACCOUNT_SUSPENDED', 403],
  ] as const)(
    'rejects %s with the matching error envelope',
    async (_case, category, code, status) => {
      apiKeys.authenticate.mockRejectedValue(authError(category, code));

      const response = await sync({ items: [validItem] });
      const payload = await response.json();

      expect(response.status).toBe(status);
      expect(payload).toMatchObject({
        success: false,
        error: { code, statusCode: status },
      });
      expect(catalog.syncProducts).not.toHaveBeenCalled();
    },
  );

  it('publishes the API-key secured sync contract in OpenAPI', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('SmartChain').build(),
    );
    const operation = document.paths['/api/v1/ingest/products']?.post;

    expect(Object.keys(operation?.responses ?? {}).sort()).toEqual([
      '200',
      '400',
      '401',
      '403',
      '413',
      '429',
      '503',
    ]);
    expect(operation?.security).toEqual([{ 'api-key': [] }]);
    const schemas = document.components?.schemas ?? {};
    const batch = schemas['SyncProductsDto'] as {
      required?: string[];
      properties?: Record<string, { maxItems?: number; minItems?: number }>;
    };
    expect(batch.required).toEqual(['items']);
    expect(batch.properties?.['items']).toMatchObject({
      minItems: 1,
      maxItems: 100,
    });
    const item = schemas['SyncProductItemDto'] as { required?: string[] };
    expect([...(item.required ?? [])].sort()).toEqual([
      'declaredValue',
      'heightCm',
      'lengthCm',
      'name',
      'sku',
      'weightG',
      'widthCm',
    ]);
  });
});
