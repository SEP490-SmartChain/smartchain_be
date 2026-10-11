import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import { AsnService } from '@smartchain/inventory';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { AsnController } from './asn.controller';
import { WarehouseAsnsController } from './warehouse-asns.controller';
const id = '00000000-0000-4000-8000-000000000001';
const warehouseId = '00000000-0000-4000-8000-000000000002';
const seller: AuthPrincipal = {
  userId: id,
  tenantId: id,
  actorScope: 'TENANT',
  roles: ['SELLER_OWNER'],
  permissions: [],
  email: 'asn@example.test',
  fullName: 'ASN tester',
  phone: null,
  avatarUrl: null,
  sessionId: id,
};
const headers = {
  authorization: 'Bearer synthetic-test',
  'content-type': 'application/json',
};
const body = {
  operationKey: id,
  warehouseId,
  cartonCount: 2,
  lines: [{ productId: id, declaredQty: 10 }],
};
describe('ASN HTTP authorization and input contract', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const asns = {
    create: jest.fn(),
    update: jest.fn(),
    submit: jest.fn(),
    cancel: jest.fn(),
    get: jest.fn(),
    list: jest.fn(),
    skuOptions: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AsnController, WarehouseAsnsController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: AsnService, useValue: asns },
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
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(seller);
    for (const method of [
      asns.create,
      asns.update,
      asns.submit,
      asns.cancel,
      asns.get,
    ])
      method.mockResolvedValue({ id });
    asns.list.mockResolvedValue({
      items: [],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    asns.skuOptions.mockResolvedValue({
      items: [],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
  });
  const post = (path: string, payload: unknown) =>
    fetch(`${url}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
  it.each(['SELLER_OWNER', 'SELLER_STAFF'] as const)(
    '%s creates a draft using authenticated tenant only',
    async (role) => {
      iam.authenticate.mockResolvedValue({ ...seller, roles: [role] });
      const response = await post('/asns', body);
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        success: true,
        data: { id },
      });
      expect(asns.create).toHaveBeenCalledWith(
        expect.objectContaining(body),
        expect.objectContaining({
          actorScope: 'TENANT',
          tenantId: id,
          sellerUserId: id,
          warehouseId,
          action: 'asn.create',
        }),
      );
    },
  );
  it.each([
    { ...body, tenantId: warehouseId },
    { ...body, ownershipScope: 'PLATFORM' },
    { ...body, cartonCount: 0 },
    { ...body, cartonCount: 1001 },
    { ...body, warehouseId: 'invalid' },
    { ...body, lines: [] },
    { ...body, lines: [{ productId: id, declaredQty: 0 }] },
    { ...body, lines: [{ productId: id, declaredQty: 1.2 }] },
    {
      ...body,
      lines: [
        { productId: id, declaredQty: 1, declaredExpiryOn: '2026-02-30' },
      ],
    },
    {
      ...body,
      lines: [
        {
          productId: id,
          declaredQty: 1,
          declaredExpiryOn: '2026-10-10T00:00:00Z',
        },
      ],
    },
  ])(
    'rejects invalid/injected input with no call to persistence',
    async (payload) => {
      expect((await post('/asns', payload)).status).toBe(400);
      expect(asns.create).not.toHaveBeenCalled();
    },
  );
  it('preserves a valid date-only expiry instead of shifting time zones', async () => {
    expect(
      (
        await post('/asns', {
          ...body,
          lines: [
            { productId: id, declaredQty: 1, declaredExpiryOn: '2027-01-01' },
          ],
        })
      ).status,
    ).toBe(201);
    expect(asns.create.mock.calls[0]?.[0].lines[0].declaredExpiryOn).toBe(
      '2027-01-01',
    );
  });
  it('accepts explicit null to clear the optional expected arrival date', async () => {
    const response = await fetch(`${url}/asns/${id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ version: 1, expectedArrivalAt: null }),
    });
    expect(response.status).toBe(200);
    expect(asns.update).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ version: 1, expectedArrivalAt: null }),
      expect.anything(),
    );
  });
  it.each([{ cartonCount: null }, { lines: null }])(
    'rejects explicit null for non-nullable draft edits',
    async (changes) => {
      const response = await fetch(`${url}/asns/${id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ version: 1, ...changes }),
      });
      expect(response.status).toBe(400);
      expect(asns.update).not.toHaveBeenCalled();
    },
  );
  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
  ] as const)('%s cannot create a seller ASN', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: [role],
      warehouseIds: [warehouseId],
    });
    expect((await post('/asns', body)).status).toBe(403);
    expect(asns.create).not.toHaveBeenCalled();
  });
  it('requires authentication', async () => {
    expect((await fetch(`${url}/asns`)).status).toBe(401);
    expect(asns.list).not.toHaveBeenCalled();
  });
  it('denies mixed-scope roles', async () => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      roles: ['SELLER_OWNER', 'ORCA_ADMIN'],
    });
    expect((await post('/asns', body)).status).toBe(403);
  });
  it('returns SKU options via its static route and standard pagination envelope', async () => {
    expect(
      (await fetch(`${url}/asns/sku-options?limit=20`, { headers })).status,
    ).toBe(200);
    expect(asns.skuOptions).toHaveBeenCalled();
    expect(asns.get).not.toHaveBeenCalled();
  });
  it('requires a nonblank cancellation reason and passes the version', async () => {
    expect(
      (await post(`/asns/${id}/cancel`, { version: 1, reason: '   ' })).status,
    ).toBe(400);
    expect(asns.cancel).not.toHaveBeenCalled();
    expect(
      (
        await post(`/asns/${id}/cancel`, {
          version: 1,
          reason: ' Seller changed plan ',
        })
      ).status,
    ).toBe(200);
    expect(asns.cancel).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ version: 1, reason: 'Seller changed plan' }),
      expect.objectContaining({ action: 'asn.update' }),
    );
  });
  it('a suspended seller cannot submit new intake', async () => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      sellerStatus: 'SUSPENDED',
    });
    expect((await post(`/asns/${id}/submit`, { version: 1 })).status).toBe(403);
    expect(asns.submit).not.toHaveBeenCalled();
  });
  it('assigned warehouse reads use the path warehouse, never an injected query grant', async () => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: ['WAREHOUSE_STAFF'],
      warehouseIds: [warehouseId],
    });
    expect(
      (await fetch(`${url}/warehouses/${warehouseId}/asns`, { headers }))
        .status,
    ).toBe(200);
    expect(asns.list).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseId }),
      expect.objectContaining({
        actorScope: 'PLATFORM',
        platformUserId: id,
        warehouseId,
        action: 'asn.read',
      }),
    );
    asns.list.mockClear();
    expect(
      (
        await fetch(`${url}/warehouses/${id}/asns?warehouseId=${warehouseId}`, {
          headers,
        })
      ).status,
    ).toBe(403);
    expect(asns.list).not.toHaveBeenCalled();
  });
});
