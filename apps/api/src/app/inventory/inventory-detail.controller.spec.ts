import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { InventoryDetailService } from '@orca/inventory';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { InventoryDetailController } from './inventory-detail.controller';

const id = '00000000-0000-4000-8000-000000000001';
const principal: AuthPrincipal = {
  userId: id,
  tenantId: id,
  sessionId: id,
  actorScope: 'TENANT',
  email: 'synthetic@example.test',
  fullName: 'Synthetic',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};

describe('InventoryDetailController HTTP authorization and filters', () => {
  let app: INestApplication;
  let base: string;
  const iam = { authenticate: jest.fn() };
  const inventory = {
    positions: jest.fn(),
    ledger: jest.fn(),
    shops: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InventoryDetailController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: InventoryDetailService, useValue: inventory },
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
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/inventory`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(principal);
    const page = {
      items: [],
      pagination: { limit: 50, hasNext: false, nextCursor: null },
    };
    inventory.positions.mockResolvedValue(page);
    inventory.ledger.mockResolvedValue(page);
    inventory.shops.mockResolvedValue([]);
  });
  const get = (path: string) =>
    fetch(base + path, {
      headers: { authorization: 'Bearer synthetic-token' },
    });

  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
  ])('enforces UC-46/47 for %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...principal,
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? id : null,
      roles: [role],
      warehouseIds: [id],
    });
    expect((await get(`/positions?warehouseId=${id}`)).status).toBe(
      ['SELLER_OWNER', 'SELLER_STAFF', 'WAREHOUSE_MANAGER'].includes(role)
        ? 200
        : 403,
    );
    expect((await get(`/ledger?warehouseId=${id}`)).status).toBe(
      ['SELLER_OWNER', 'OPS_DISPATCHER', 'WAREHOUSE_MANAGER'].includes(role)
        ? 200
        : 403,
    );
  });
  it('rejects a warehouse manager without warehouse assignments', async () => {
    iam.authenticate.mockResolvedValue({
      ...principal,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [],
    });
    expect((await get(`/positions?warehouseId=${id}`)).status).toBe(403);
    expect(inventory.positions).not.toHaveBeenCalled();
  });
  it('takes seller scope from identity and returns standard paginated envelope', async () => {
    const response = await get('/positions?lotCode=%20LOT%20');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: [],
      meta: { pagination: { limit: 50 } },
    });
    expect(inventory.positions).toHaveBeenCalledWith(
      expect.objectContaining({ lotCode: 'LOT' }),
      expect.objectContaining({
        tenantId: id,
        sellerUserId: id,
        actorScope: 'TENANT',
        action: 'inventory.read',
      }),
    );
  });
  it('validates the query warehouse using inventory-granted roles even for a manager/admin union', async () => {
    iam.authenticate.mockResolvedValue({
      ...principal,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER', 'ORCA_ADMIN'],
      warehouseIds: [id],
    });
    const foreign = '00000000-0000-4000-8000-000000000002';
    expect((await get(`/positions?warehouseId=${foreign}`)).status).toBe(403);
    expect((await get(`/ledger?warehouseId=${foreign}`)).status).toBe(403);
    expect(inventory.positions).not.toHaveBeenCalled();
    expect(inventory.ledger).not.toHaveBeenCalled();
    expect((await get(`/positions?warehouseId=${id}`)).status).toBe(200);
    expect(inventory.positions).toHaveBeenCalledWith(expect.anything(), {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId: id,
      action: 'inventory.read',
    });
  });
  it.each([
    'tenantId=' + id,
    'limit=101',
    'warehouseId=bad',
    'expiresBefore=not-a-date',
    'expiresBefore=2026-02-30',
    'expiresBefore=2026-10-10T00:00:00Z',
    'movementType=UNKNOWN',
  ])('rejects invalid query %s', async (query) => {
    expect((await get('/positions?' + query)).status).toBe(400);
    expect(inventory.positions).not.toHaveBeenCalled();
  });
  it('accepts canonical PostgreSQL UUIDs used by deterministic demo seed IDs', async () => {
    const seedId = '00000015-0000-0000-0000-000000000001';
    expect(
      (await get(`/positions?warehouseId=${seedId}&cursor=${seedId}`)).status,
    ).toBe(200);
    expect(inventory.positions).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseId: seedId, cursor: seedId }),
      expect.anything(),
    );
  });
  it('allows platform warehouse managers to filter by tenantId and rejects invalid tenantId', async () => {
    const shopId = '00000000-0000-4000-8000-000000000099';
    iam.authenticate.mockResolvedValue({
      ...principal,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [id],
    });
    expect(
      (await get(`/positions?warehouseId=${id}&tenantId=${shopId}`)).status,
    ).toBe(200);
    expect(inventory.positions).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseId: id, tenantId: shopId }),
      expect.anything(),
    );
    expect(
      (await get(`/ledger?warehouseId=${id}&tenantId=${shopId}`)).status,
    ).toBe(200);
    expect(inventory.ledger).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseId: id, tenantId: shopId }),
      expect.anything(),
    );
    expect(
      (await get(`/positions?warehouseId=${id}&tenantId=bad`)).status,
    ).toBe(400);
  });
  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
  ])('enforces warehouse shop list access for %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...principal,
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? id : null,
      roles: [role],
      warehouseIds: [id],
    });
    expect((await get(`/shops?warehouseId=${id}`)).status).toBe(
      ['WAREHOUSE_MANAGER', 'OPS_DISPATCHER'].includes(role) ? 200 : 403,
    );
  });
  it('documents both read contracts and shops in Swagger', () => {
    const swagger = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    );
    expect(swagger.paths['/api/v1/inventory/shops']?.get).toBeDefined();
    expect(swagger.paths['/api/v1/inventory/positions']?.get).toBeDefined();
    expect(swagger.paths['/api/v1/inventory/ledger']?.get).toBeDefined();
  });
});
