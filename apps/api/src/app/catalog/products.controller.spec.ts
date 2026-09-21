import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import { CatalogService, type Product } from '@smartchain/catalog';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ProductsController } from './products.controller';

const admin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  phone: null,
  avatarUrl: null,
  roles: ['TENANT_ADMIN'],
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
};

describe('ProductsController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const catalog = { listProducts: jest.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ProductsController],
      providers: [
        { provide: IamService, useValue: iam },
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
    iam.authenticate.mockResolvedValue(admin);
    catalog.listProducts.mockResolvedValue({
      items: [product],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
  });

  const authorization = { authorization: 'Bearer access-token' };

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

  it('rejects authenticated users without Tenant Admin or Dispatcher role with a stable error envelope', async () => {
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

  it('allows the Dispatcher role to view the product catalog', async () => {
    iam.authenticate.mockResolvedValue({ ...admin, roles: ['DISPATCHER'] });

    const response = await fetch(`${baseUrl}/v1/catalog/products`, {
      headers: authorization,
    });

    expect(response.status).toBe(200);
    expect(catalog.listProducts).toHaveBeenCalledWith(
      admin.tenantId,
      expect.anything(),
    );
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
});
