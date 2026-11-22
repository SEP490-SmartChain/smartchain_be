import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { ReceiptStockService } from '@orca/inventory';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import {
  ReceiptAutoStockController,
  ReceiptStockController,
} from './receipt-stock.controller';
const id = '00000000-0000-4000-8000-000000000001';
const warehouseId = '00000000-0000-4000-8000-000000000002';
const seller: AuthPrincipal = {
  userId: id,
  tenantId: id,
  actorScope: 'TENANT',
  roles: ['SELLER_OWNER'],
  permissions: [],
  email: 'photo@example.test',
  fullName: 'Photo tester',
  phone: null,
  avatarUrl: null,
  sessionId: id,
};
const headers = {
  authorization: 'Bearer synthetic-photo-test',
  'content-type': 'application/json',
};
describe('SS-1072 stock HTTP validation and role contract', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const stock = {
    get: jest.fn(),
    post: jest.fn(),
    receiveFinalized: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ReceiptStockController, ReceiptAutoStockController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: ReceiptStockService, useValue: stock },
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
    stock.get.mockResolvedValue({ items: [] });
    stock.post.mockResolvedValue({ id, status: 'PROPOSED' });
  });

  const path = `/warehouses/${warehouseId}/asns/${id}/receiving/records/${id}/stock`;
  const input = { operationKey: id, expectedVersion: 5, binId: warehouseId };
  const post = (body: unknown) =>
    fetch(`${url}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  const staff = () =>
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_STAFF'],
      warehouseIds: [warehouseId],
    });
  it('derives Staff, warehouse and QC action from authenticated identity', async () => {
    staff();
    expect((await post(input)).status).toBe(200);
    expect(stock.post).toHaveBeenCalledWith(id, id, input, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'inventory.update',
    });
  });
  it.each([
    { operationKey: 'bad' },
    { expectedVersion: 0 },
    { expectedVersion: '5' },
    { binId: 'bad' },
    { quarantineBinId: 'bad' },
    { tenantId: id },
    { acceptedQty: 7 },
    { stockState: 'SELLABLE' },
    { actorId: id },
    { receivingRecordId: id },
  ])('rejects invalid/forged input %j', async (changes) => {
    staff();
    expect((await post({ ...input, ...changes })).status).toBe(400);
    expect(stock.post).not.toHaveBeenCalled();
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
  ])('denies %s stock writes', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? id : null,
      roles: [role],
      warehouseIds: [warehouseId],
    });
    expect((await post(input)).status).toBe(403);
    expect(stock.post).not.toHaveBeenCalled();
  });
  it('denies mixed roles, legacy role and missing warehouse assignment', async () => {
    for (const principal of [
      {
        ...seller,
        actorScope: 'PLATFORM',
        tenantId: null,
        roles: ['WAREHOUSE_STAFF', 'SELLER_OWNER'],
        warehouseIds: [warehouseId],
      },
      {
        ...seller,
        actorScope: 'PLATFORM',
        tenantId: null,
        roles: ['WAREHOUSE_STAFF'],
        warehouseIds: [],
      },
      {
        ...seller,
        actorScope: 'PLATFORM',
        tenantId: null,
        roles: ['ADMIN'],
        warehouseIds: [warehouseId],
      },
    ]) {
      iam.authenticate.mockResolvedValue(principal);
      expect((await post(input)).status).toBe(403);
    }
  });
  it('permits assigned Staff/Manager GET without granting write controls', async () => {
    for (const role of ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER']) {
      iam.authenticate.mockResolvedValue({
        ...seller,
        actorScope: 'PLATFORM',
        tenantId: null,
        roles: [role],
        warehouseIds: [warehouseId],
      });
      expect((await fetch(`${url}${path}`, { headers })).status).toBe(200);
    }
  });
  it('rejects overlong bin searches and unknown query authority', async () => {
    staff();
    for (const query of [`binSearch=${'x'.repeat(65)}`, `tenantId=${id}`])
      expect((await fetch(`${url}${path}?${query}`, { headers })).status).toBe(
        400,
      );
  });
  it('denies non-warehouse roles reading physical stock and rejects missing authentication', async () => {
    for (const role of [
      'SELLER_OWNER',
      'SELLER_STAFF',
      'ORCA_ADMIN',
      'OPS_DISPATCHER',
      'ORCA_ACCOUNTANT',
    ]) {
      iam.authenticate.mockResolvedValue({
        ...seller,
        actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
        tenantId: role.startsWith('SELLER') ? id : null,
        roles: [role],
        warehouseIds: [warehouseId],
      });
      expect((await fetch(`${url}${path}`, { headers })).status).toBe(403);
    }
    expect((await fetch(`${url}${path}`)).status).toBe(401);
  });
  it('routes automatic recognition retries only for assigned Staff with derived context', async () => {
    const autoPath = `${url}/warehouses/${warehouseId}/asns/${id}/receiving/stock/auto`;
    stock.receiveFinalized.mockResolvedValue({ received: [], pending: [] });
    staff();

    const response = await fetch(autoPath, { method: 'POST', headers });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { received: [], pending: [] },
    });
    expect(stock.receiveFinalized).toHaveBeenCalledWith(id, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'inventory.update',
    });
    stock.receiveFinalized.mockClear();
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [warehouseId],
    });
    expect((await fetch(autoPath, { method: 'POST', headers })).status).toBe(
      403,
    );
    expect(stock.receiveFinalized).not.toHaveBeenCalled();
  });
});
