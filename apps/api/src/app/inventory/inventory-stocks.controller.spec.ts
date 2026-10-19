import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import {
  InventoryService,
  LowStockScanService,
  type InventoryStockLevel,
} from '@orca/inventory';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { InventoryStocksController } from './inventory-stocks.controller';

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
const warehouseId = '00000000-0000-4000-8000-000000000030';
const stockLevel: InventoryStockLevel = {
  id: '00000000-0000-4000-8000-000000000020',
  productId: '00000000-0000-4000-8000-000000000010',
  sku: 'SKU-001',
  productName: 'Sample Product',
  warehouseId,
  warehouseCode: 'HN-01',
  warehouseName: 'Ha Noi Hub',
  onHandQty: 10,
  reservedQty: 2,
  availableQty: 8,
  lastSyncedAt: new Date('2026-09-20T02:00:00.000Z'),
};

describe('InventoryStocksController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const inventory = { listStockLevels: jest.fn(), getStockSummary: jest.fn() };
  const lowStockScanService = { getRunningLowItems: jest.fn() };
  const authorization = { authorization: 'Bearer access-token' };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InventoryStocksController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: InventoryService, useValue: inventory },
        { provide: LowStockScanService, useValue: lowStockScanService },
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
    inventory.listStockLevels.mockResolvedValue({
      items: [stockLevel],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    inventory.getStockSummary.mockResolvedValue({
      totalSkus: 248,
      availableUnits: 14820,
    });
  });

  function get(
    path: string,
    headers: Record<string, string> = authorization,
  ): Promise<Response> {
    return fetch(`${baseUrl}${path}`, { headers });
  }

  describe('GET /v1/inventory/stocks', () => {
    it('returns tenant-scoped stock levels with pagination in meta, not data', async () => {
      const response = await get(
        `/v1/inventory/stocks?limit=20&search=sku&warehouseId=${warehouseId}`,
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: [
          {
            id: stockLevel.id,
            sku: 'SKU-001',
            warehouseCode: 'HN-01',
            onHandQty: 10,
            reservedQty: 2,
            availableQty: 8,
            lastSyncedAt: '2026-09-20T02:00:00.000Z',
          },
        ],
        meta: {
          pagination: { limit: 20, hasNext: false, nextCursor: null },
        },
      });
      expect(inventory.listStockLevels).toHaveBeenCalledWith(
        admin.tenantId,
        expect.objectContaining({ limit: 20, search: 'sku', warehouseId }),
        expect.objectContaining({
          actorScope: 'TENANT',
          sellerUserId: admin.userId,
          tenantId: admin.tenantId,
          action: 'inventory.read',
        }),
      );
    });

    it('applies the default limit and trims the search term', async () => {
      const response = await get('/v1/inventory/stocks?search=%20%20tee%20');

      expect(response.status).toBe(200);
      expect(inventory.listStockLevels).toHaveBeenCalledWith(
        admin.tenantId,
        expect.objectContaining({ limit: 20, search: 'tee' }),
        expect.objectContaining({
          actorScope: 'TENANT',
          sellerUserId: admin.userId,
          tenantId: admin.tenantId,
          action: 'inventory.read',
        }),
      );
    });

    it.each([['1'], ['100']])(
      'accepts the inclusive limit %s',
      async (limit) => {
        const response = await get(`/v1/inventory/stocks?limit=${limit}`);

        expect(response.status).toBe(200);
      },
    );

    it.each([
      ['cursor is not a UUID', 'cursor=not-a-uuid'],
      ['warehouseId is not a UUID', 'warehouseId=warehouse-1'],
      ['limit is zero', 'limit=0'],
      ['limit exceeds 100', 'limit=101'],
      ['limit is not a number', 'limit=abc'],
      ['search exceeds 100 characters', `search=${'x'.repeat(101)}`],
      ['an unknown query parameter is sent', 'tenantId=other-tenant'],
    ])('rejects with 400 when %s', async (_case, query) => {
      const response = await get(`/v1/inventory/stocks?${query}`);
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'VALIDATION.INVALID_REQUEST', statusCode: 400 },
      });
      expect(inventory.listStockLevels).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/inventory/stocks/summary', () => {
    it('returns the tenant KPI summary in the success envelope', async () => {
      const response = await get('/v1/inventory/stocks/summary');
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: { totalSkus: 248, availableUnits: 14820 },
      });
      expect(inventory.getStockSummary).toHaveBeenCalledWith(
        admin.tenantId,
        expect.objectContaining({
          actorScope: 'TENANT',
          sellerUserId: admin.userId,
          tenantId: admin.tenantId,
          action: 'inventory.read',
        }),
      );
    });
  });

  describe.each([
    ['/v1/inventory/stocks', 'listStockLevels'],
    ['/v1/inventory/stocks/summary', 'getStockSummary'],
  ] as const)('authorization of %s', (path, handler) => {
    it('rejects requests without a Bearer token with 401', async () => {
      const response = await get(path, {});
      const body = await response.json();

      expect(response.status).toBe(401);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.UNAUTHENTICATED', statusCode: 401 },
      });
      expect(inventory[handler]).not.toHaveBeenCalled();
    });

    it('allows the SELLER_STAFF role with 200', async () => {
      iam.authenticate.mockResolvedValue({
        ...admin,
        roles: ['SELLER_STAFF'],
      });

      const response = await get(path);

      expect(response.status).toBe(200);
      expect(inventory[handler]).toHaveBeenCalledTimes(1);
      expect(inventory[handler].mock.calls[0]?.[0]).toBe(admin.tenantId);
    });

    it.each([
      ['legacy TENANT_ADMIN', ['TENANT_ADMIN']],
      ['legacy DISPATCHER', ['DISPATCHER']],
      ['legacy ACCOUNTANT', ['ACCOUNTANT']],
      ['platform ORCA_ADMIN', ['ORCA_ADMIN']],
      ['mixed scope roles', ['SELLER_OWNER', 'ORCA_ADMIN']],
    ])('rejects %s with 403', async (_label, roles) => {
      iam.authenticate.mockResolvedValue({ ...admin, roles });

      const response = await get(path);
      const body = await response.json();

      expect(response.status).toBe(403);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
      });
      expect(inventory[handler]).not.toHaveBeenCalled();
    });

    it('rejects a principal without a tenant workspace with 403', async () => {
      iam.authenticate.mockResolvedValue({ ...admin, tenantId: null });

      const response = await get(path);
      const body = await response.json();

      expect(response.status).toBe(403);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
      });
      expect(inventory[handler]).not.toHaveBeenCalled();
    });
  });

  it('publishes both contracts in OpenAPI', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('orca').build(),
    );
    const list = document.paths['/api/v1/inventory/stocks']?.get;
    const summary = document.paths['/api/v1/inventory/stocks/summary']?.get;
    const names = (parameters: readonly unknown[] | undefined): string[] =>
      (parameters ?? []).map(
        (parameter) => (parameter as { name: string }).name,
      );

    expect(Object.keys(list?.responses ?? {}).sort()).toEqual([
      '200',
      '400',
      '401',
      '403',
    ]);
    expect(names(list?.parameters).sort()).toEqual([
      'cursor',
      'limit',
      'search',
      'warehouseId',
    ]);
    expect(Object.keys(summary?.responses ?? {}).sort()).toEqual([
      '200',
      '401',
      '403',
    ]);
    expect(names(summary?.parameters)).toEqual([]);
    expect(
      document.paths['/api/v1/inventory/stocks/running-low']?.get,
    ).toBeDefined();
  });

  it('returns running-low stock items with replenishment suggestions', async () => {
    iam.authenticate.mockResolvedValueOnce(admin);
    lowStockScanService.getRunningLowItems.mockResolvedValueOnce([
      {
        productId: 'prod-1',
        sku: 'SKU-01',
        productName: 'Sample Product',
        warehouseId,
        warehouseCode: 'HN-01',
        warehouseName: 'Ha Noi Hub',
        region: 'NORTH',
        availableStock: 20,
        dailyVelocity: 5,
        daysOfStockLeft: 4,
        thresholdDays: 7,
        transitDays: 2,
        bufferDays: 5,
        suggestedReplenishmentQty: 85,
        urgencyLevel: 'WARNING',
      },
    ]);

    const response = await fetch(`${baseUrl}/v1/inventory/stocks/running-low`, {
      headers: authorization,
    });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      data: Array<{
        suggestedReplenishmentQty: number;
        daysOfStockLeft: number;
      }>;
    };
    expect(payload.data).toHaveLength(1);
    expect(payload.data[0]?.suggestedReplenishmentQty).toBe(85);
    expect(payload.data[0]?.daysOfStockLeft).toBe(4);
  });
});
