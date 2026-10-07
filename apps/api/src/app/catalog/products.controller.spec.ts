import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import {
  AuthGuard,
  OrcaActionGuard,
  IamService,
  type AuthPrincipal,
} from '@smartchain/iam';
import {
  CatalogService,
  productModifiedConcurrently,
  productNotFound,
  type Product,
} from '@smartchain/catalog';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ProductsController } from './products.controller';

const admin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  actorScope: 'TENANT',
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};
const product: Product = {
  id: '00000000-0000-4000-8000-000000000010',
  sku: 'SKU-001',
  name: 'Sample Product',
  weightG: 500,
  lengthCm: '10.5',
  widthCm: '5.25',
  heightCm: '3',
  declaredValue: '120000',
  isActive: true,
  createdAt: new Date('2026-09-01T02:00:00.000Z'),
  updatedAt: new Date('2026-09-02T02:00:00.000Z'),
};
const validUpdate = {
  name: 'Sample Product v2',
  weightG: 750,
  lengthCm: 20.5,
  widthCm: 10,
  heightCm: 8.25,
  declaredValue: 150000,
  isActive: true,
  expectedUpdatedAt: '2026-09-02T02:00:00.000Z',
};

describe('ProductsController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const catalog = {
    productOutstanding: jest.fn(),
    deactivateProduct: jest.fn(),
    listProducts: jest.fn(),
    updateProduct: jest.fn(),
    createProduct: jest.fn(),
    configureProduct: jest.fn(),
    importProducts: jest.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ProductsController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: CatalogService, useValue: catalog },
        I18nMessageService,
        { provide: APP_GUARD, useClass: AuthGuard },
        OrcaActionGuard,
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
    iam.authenticate.mockResolvedValue(admin);
    catalog.listProducts.mockResolvedValue({
      items: [product],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    catalog.productOutstanding.mockResolvedValue({
      stockUnits: 15,
      openOrders: 2,
    });
    catalog.deactivateProduct.mockResolvedValue({
      product: { ...product, isActive: false },
      outstanding: { stockUnits: 15, openOrders: 2 },
    });
    catalog.updateProduct.mockResolvedValue(product);
    catalog.createProduct.mockResolvedValue(product);
    catalog.configureProduct.mockResolvedValue(product);
    catalog.importProducts.mockResolvedValue({
      created: 1,
      unchanged: 0,
      rejected: 0,
      items: [{ row: 2, sku: product.sku, status: 'CREATED', id: product.id }],
    });
  });

  const authorization = { authorization: 'Bearer access-token' };

  const createRow = {
    sku: product.sku,
    name: product.name,
    weightG: product.weightG,
    lengthCm: 10.5,
    widthCm: 5.25,
    heightCm: 3,
    declaredValue: 120000,
  };
  function writeRequest(path: string, method: string, body: unknown) {
    return fetch(`${baseUrl}/v1/catalog/products${path}`, {
      method,
      headers: { ...authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  it('reviews own seller work and deactivates without deleting existing stock or orders', async () => {
    const review = await fetch(
      `${baseUrl}/v1/catalog/products/${product.id}/deactivation-summary`,
      { headers: authorization },
    );
    expect(review.status).toBe(200);
    expect(await review.json()).toMatchObject({
      data: { stockUnits: 15, openOrders: 2 },
    });
    const response = await writeRequest(`/${product.id}/deactivate`, 'POST', {
      reason: '  Catalog discontinued  ',
      expectedUpdatedAt: product.updatedAt.toISOString(),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        product: { isActive: false },
        outstanding: { stockUnits: 15, openOrders: 2 },
      },
    });
    expect(catalog.deactivateProduct).toHaveBeenCalledWith(
      {
        actorScope: 'TENANT',
        tenantId: admin.tenantId,
        sellerUserId: admin.userId,
        action: 'catalog.update',
      },
      product.id,
      expect.objectContaining({
        reason: 'Catalog discontinued',
        expectedUpdatedAt: product.updatedAt,
      }),
    );
  });
  it.each([
    { reason: '' },
    { reason: '  ' },
    { reason: 'a'.repeat(501) },
    { expectedUpdatedAt: 'invalid' },
    { tenantId: admin.tenantId },
    { actorUserId: admin.userId },
  ])(
    'rejects malformed deactivation or injected scope %j',
    async (override) => {
      const response = await writeRequest(`/${product.id}/deactivate`, 'POST', {
        reason: 'Discontinued',
        expectedUpdatedAt: product.updatedAt.toISOString(),
        ...override,
      });
      expect(response.status).toBe(400);
      expect(catalog.deactivateProduct).not.toHaveBeenCalled();
    },
  );
  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'SELLER_STAFF',
    'TENANT_ADMIN',
    'ACCOUNTANT',
  ])('denies priced SKU lifecycle to %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...admin,
      roles: [role],
      ...(role.startsWith('SELLER')
        ? {}
        : { actorScope: 'PLATFORM', tenantId: null }),
    });
    expect(
      (
        await fetch(
          `${baseUrl}/v1/catalog/products/${product.id}/deactivation-summary`,
          { headers: authorization },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await writeRequest(`/${product.id}/deactivate`, 'POST', {
          reason: 'Discontinued',
          expectedUpdatedAt: product.updatedAt.toISOString(),
        })
      ).status,
    ).toBe(403);
    expect(catalog.productOutstanding).not.toHaveBeenCalled();
    expect(catalog.deactivateProduct).not.toHaveBeenCalled();
  });
  it('returns the stable stale-edit conflict from deactivation', async () => {
    catalog.deactivateProduct.mockRejectedValue(
      productModifiedConcurrently(product.id),
    );
    const response = await writeRequest(`/${product.id}/deactivate`, 'POST', {
      reason: 'Discontinued',
      expectedUpdatedAt: product.updatedAt.toISOString(),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: 'CATALOG.PRODUCT_MODIFIED_CONCURRENTLY' },
    });
  });

  it('creates SKU with server defaults and rejects tenant injection', async () => {
    const response = await writeRequest('', 'POST', createRow);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { sku: product.sku },
    });
    expect(catalog.createProduct).toHaveBeenCalledWith(
      admin.tenantId,
      expect.objectContaining({
        trackLot: true,
        trackExpiry: false,
        nearExpiryDays: 30,
      }),
    );
    expect(
      (
        await writeRequest('', 'POST', {
          ...createRow,
          tenantId: admin.tenantId,
        })
      ).status,
    ).toBe(400);
  });
  it('accepts independent import rows, but rejects empty and oversized imports', async () => {
    expect(
      (
        await writeRequest('/import', 'POST', {
          items: [createRow, { sku: 'BAD' }],
        })
      ).status,
    ).toBe(200);
    expect(catalog.importProducts).toHaveBeenCalledWith(admin.tenantId, [
      createRow,
      { sku: 'BAD' },
    ]);
    expect((await writeRequest('/import', 'POST', { items: [] })).status).toBe(
      400,
    );
    expect(
      (
        await writeRequest('/import', 'POST', {
          items: Array.from({ length: 101 }, () => createRow),
        })
      ).status,
    ).toBe(400);
  });
  it('validates configuration boundaries and forwards the optimistic token', async () => {
    const config = {
      trackLot: true,
      trackExpiry: true,
      shelfLifeDays: 90,
      minInboundShelfLifePct: 50,
      minOutboundDays: 7,
      nearExpiryDays: 30,
      expectedUpdatedAt: product.updatedAt.toISOString(),
    };
    expect(
      (await writeRequest(`/${product.id}/configuration`, 'PATCH', config))
        .status,
    ).toBe(200);
    expect(catalog.configureProduct).toHaveBeenCalledWith(
      admin.tenantId,
      product.id,
      expect.objectContaining({
        expectedUpdatedAt: product.updatedAt,
        minOutboundDays: 7,
        nearExpiryDays: 30,
      }),
    );
    expect(
      (
        await writeRequest(`/${product.id}/configuration`, 'PATCH', {
          ...config,
          minInboundShelfLifePct: 101,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await writeRequest(`/${product.id}/configuration`, 'PATCH', {
          ...config,
          expectedUpdatedAt: 'invalid',
        })
      ).status,
    ).toBe(400);
  });
  it.each([
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
  ])('denies SKU mutations for %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...admin,
      roles: [role],
      ...(role.startsWith('SELLER')
        ? {}
        : { actorScope: 'PLATFORM', tenantId: null }),
    });
    expect((await writeRequest('', 'POST', createRow)).status).toBe(403);
    expect(
      (await writeRequest('/import', 'POST', { items: [createRow] })).status,
    ).toBe(403);
    expect(catalog.createProduct).not.toHaveBeenCalled();
    expect(catalog.importProducts).not.toHaveBeenCalled();
  });

  it('returns a tenant-scoped list with pagination in meta, not data', async () => {
    const response = await fetch(
      `${baseUrl}/v1/catalog/products?limit=20&search=sku&isActive=true`,
      { headers: authorization },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: [{ id: product.id, sku: product.sku }],
      meta: {
        pagination: { limit: 20, hasNext: false, nextCursor: null },
      },
    });
    expect(catalog.listProducts).toHaveBeenCalledWith(
      admin.tenantId,
      expect.objectContaining({ limit: 20, search: 'sku', isActive: true }),
    );
  });

  it('rejects an invalid isActive query value before calling the service', async () => {
    const response = await fetch(
      `${baseUrl}/v1/catalog/products?isActive=maybe`,
      { headers: authorization },
    );

    expect(response.status).toBe(400);
    expect(catalog.listProducts).not.toHaveBeenCalled();
  });

  it('rejects a non-UUID cursor before it can reach the Prisma query', async () => {
    const response = await fetch(
      `${baseUrl}/v1/catalog/products?cursor=not-a-uuid`,
      { headers: authorization },
    );

    expect(response.status).toBe(400);
    expect(catalog.listProducts).not.toHaveBeenCalled();
  });

  it('rejects requests without a Bearer token with a stable error envelope', async () => {
    const response = await fetch(`${baseUrl}/v1/catalog/products`);
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body).toMatchObject({
      success: false,
      error: { code: 'AUTH.UNAUTHENTICATED', statusCode: 401 },
    });
    expect(catalog.listProducts).not.toHaveBeenCalled();
  });

  it('rejects authenticated users without Seller Owner role with a stable error envelope', async () => {
    iam.authenticate.mockResolvedValue({ ...admin, roles: ['ACCOUNTANT'] });

    const response = await fetch(`${baseUrl}/v1/catalog/products`, {
      headers: authorization,
    });
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body).toMatchObject({
      success: false,
      error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
    });
    expect(catalog.listProducts).not.toHaveBeenCalled();
  });

  it('denies Seller Staff the catalog projection containing declared values', async () => {
    iam.authenticate.mockResolvedValue({ ...admin, roles: ['SELLER_STAFF'] });

    const response = await fetch(`${baseUrl}/v1/catalog/products`, {
      headers: authorization,
    });

    expect(response.status).toBe(403);
    expect(catalog.listProducts).not.toHaveBeenCalled();
  });

  it('publishes the list contract in OpenAPI', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('SmartChain').build(),
    );
    const list = document.paths['/api/v1/catalog/products']?.get;

    expect(list?.responses['200']).toBeDefined();
    expect(list?.responses['400']).toBeDefined();
    expect(list?.responses['401']).toBeDefined();
    expect(list?.responses['403']).toBeDefined();

    const parameterNames = (list?.parameters ?? []).map(
      (parameter) => (parameter as { name: string }).name,
    );
    expect(parameterNames).toEqual(
      expect.arrayContaining(['limit', 'cursor', 'search', 'isActive']),
    );
  });

  describe('PATCH /v1/catalog/products/:id', () => {
    const url = `/v1/catalog/products/${product.id}`;

    function patch(body: unknown, id = product.id): Promise<Response> {
      return fetch(`${baseUrl}/v1/catalog/products/${id}`, {
        method: 'PATCH',
        headers: { ...authorization, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    it('returns the updated product in the success envelope for Seller Owner', async () => {
      const response = await patch(validUpdate);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: {
          id: product.id,
          sku: product.sku,
          updatedAt: product.updatedAt.toISOString(),
        },
        meta: { path: `/api${url}` },
      });
      expect(catalog.updateProduct).toHaveBeenCalledWith(
        admin.tenantId,
        product.id,
        expect.objectContaining({
          ...validUpdate,
          expectedUpdatedAt: new Date(validUpdate.expectedUpdatedAt),
        }),
      );
    });

    it.each([
      ['weightG is zero', { weightG: 0 }],
      ['weightG exceeds 100 kg', { weightG: 100_001 }],
      ['weightG is not an integer', { weightG: 500.5 }],
      ['lengthCm is negative', { lengthCm: -1 }],
      ['widthCm is zero', { widthCm: 0 }],
      ['heightCm exceeds 200 cm', { heightCm: 200.01 }],
      ['lengthCm has more than two decimals', { lengthCm: 10.123 }],
      ['lengthCm is a string', { lengthCm: '10' }],
      ['declaredValue is negative', { declaredValue: -1 }],
      ['declaredValue is fractional', { declaredValue: 10.5 }],
      ['name is blank', { name: '   ' }],
      ['name exceeds 255 characters', { name: 'x'.repeat(256) }],
      ['isActive is not a boolean', { isActive: 'yes' }],
      ['expectedUpdatedAt is not ISO 8601', { expectedUpdatedAt: 'yesterday' }],
      ['expectedUpdatedAt is an empty string', { expectedUpdatedAt: '' }],
      [
        'expectedUpdatedAt uses ISO 8601 basic format that Date cannot parse',
        { expectedUpdatedAt: '20260902' },
      ],
      [
        'expectedUpdatedAt uses ISO 8601 week format that Date cannot parse',
        { expectedUpdatedAt: '2026-W37-1' },
      ],
      [
        'expectedUpdatedAt uses ISO 8601 ordinal format that Date cannot parse',
        { expectedUpdatedAt: '2026-246' },
      ],
      ['the immutable sku is sent', { sku: 'SKU-NEW' }],
    ])('rejects with 400 when %s', async (_case, override) => {
      const response = await patch({ ...validUpdate, ...override });
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'VALIDATION.INVALID_REQUEST', statusCode: 400 },
      });
      expect(catalog.updateProduct).not.toHaveBeenCalled();
    });

    it('accepts the inclusive upper bounds of weight and dimensions', async () => {
      const response = await patch({
        ...validUpdate,
        weightG: 100_000,
        lengthCm: 200,
        widthCm: 200,
        heightCm: 200,
        declaredValue: 0,
      });

      expect(response.status).toBe(200);
    });

    it('rejects with 400 when a required field is missing', async () => {
      const withoutHeight: Partial<typeof validUpdate> = { ...validUpdate };
      delete withoutHeight.heightCm;

      const response = await patch(withoutHeight);

      expect(response.status).toBe(400);
      expect(catalog.updateProduct).not.toHaveBeenCalled();
    });

    it('rejects with 400 when the product id is not a UUID', async () => {
      const response = await patch(validUpdate, 'not-a-uuid');

      expect(response.status).toBe(400);
      expect(catalog.updateProduct).not.toHaveBeenCalled();
    });

    it('rejects the Seller Staff role with 403 because only Seller Owner can edit SKUs', async () => {
      iam.authenticate.mockResolvedValue({ ...admin, roles: ['SELLER_STAFF'] });

      const response = await patch(validUpdate);
      const body = await response.json();

      expect(response.status).toBe(403);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
      });
      expect(catalog.updateProduct).not.toHaveBeenCalled();
    });

    it('rejects requests without a Bearer token with 401', async () => {
      const response = await fetch(`${baseUrl}${url}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(validUpdate),
      });

      expect(response.status).toBe(401);
      expect(catalog.updateProduct).not.toHaveBeenCalled();
    });

    it('maps CATALOG.PRODUCT_NOT_FOUND to 404', async () => {
      catalog.updateProduct.mockRejectedValue(productNotFound(product.id));

      const response = await patch(validUpdate);
      const body = await response.json();

      expect(response.status).toBe(404);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'CATALOG.PRODUCT_NOT_FOUND', statusCode: 404 },
      });
    });

    it('maps CATALOG.PRODUCT_MODIFIED_CONCURRENTLY to 409', async () => {
      catalog.updateProduct.mockRejectedValue(
        productModifiedConcurrently(product.id),
      );

      const response = await patch(validUpdate);
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body).toMatchObject({
        success: false,
        error: {
          code: 'CATALOG.PRODUCT_MODIFIED_CONCURRENTLY',
          statusCode: 409,
        },
      });
    });

    it('publishes the update contract in OpenAPI', () => {
      const document = SwaggerModule.createDocument(
        app,
        new DocumentBuilder().setTitle('SmartChain').build(),
      );
      const operation = document.paths['/api/v1/catalog/products/{id}']?.patch;

      expect(Object.keys(operation?.responses ?? {}).sort()).toEqual([
        '200',
        '400',
        '401',
        '403',
        '404',
        '409',
      ]);
      const parameterNames = (operation?.parameters ?? []).map(
        (parameter) => (parameter as { name: string }).name,
      );
      expect(parameterNames).toEqual(['id']);

      const schema = document.components?.schemas?.['UpdateProductDto'] as
        | { required?: string[] }
        | undefined;
      expect([...(schema?.required ?? [])].sort()).toEqual([
        'declaredValue',
        'expectedUpdatedAt',
        'heightCm',
        'isActive',
        'lengthCm',
        'name',
        'weightG',
        'widthCm',
      ]);
    });
  });
});
