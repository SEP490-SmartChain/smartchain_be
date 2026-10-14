import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import { BinRelocationService } from '@smartchain/inventory';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { BinRelocationController } from './bin-relocation.controller';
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
describe('UC-44 relocation HTTP validation and roles', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const stock = {
    positions: jest.fn(),
    destinations: jest.fn(),
    relocate: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [BinRelocationController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: BinRelocationService, useValue: stock },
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
    stock.positions.mockResolvedValue({ items: [], nextCursor: null });
    stock.destinations.mockResolvedValue({ bins: [], moreBins: false });
    stock.relocate.mockResolvedValue({
      id,
      sourceStockId: id,
      toBinId: warehouseId,
      qty: 3,
      stockState: 'SELLABLE',
      sourceVersion: 3,
    });
  });

  const path = `/warehouses/${warehouseId}/putaway/relocation`;
  const input = {
    operationKey: id,
    expectedVersion: 2,
    toBinId: warehouseId,
    fromBinScan: 'A-1',
    toBinScan: 'B-1',
    skuScan: 'SKU-1',
    lotScan: 'LOT-1',
    qty: 3,
    reason: 'Move goods to suitable bin',
  };
  const principal = (role: AuthPrincipal['roles'][number]): AuthPrincipal => ({
    ...seller,
    actorScope: 'PLATFORM',
    tenantId: null,
    roles: [role],
    warehouseIds: [warehouseId],
  });
  const post = (body: unknown) =>
    fetch(`${url}${path}/${id}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  it.each(['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'] as const)(
    '%s uses only the dedicated relocation action',
    async (role) => {
      iam.authenticate.mockResolvedValue(principal(role));
      expect((await post(input)).status).toBe(200);
      expect(stock.relocate).toHaveBeenCalledWith(id, input, {
        actorScope: 'PLATFORM',
        platformUserId: id,
        warehouseId,
        action: 'putaway.create',
      });
    },
  );
  it('operational lookup and bounded destination search carry assigned warehouse scope', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    expect((await fetch(`${url}${path}`, { headers })).status).toBe(200);
    expect(
      (await fetch(`${url}${path}/${id}/bins?search=A%25_`, { headers }))
        .status,
    ).toBe(200);
    expect(stock.destinations).toHaveBeenCalledWith(
      id,
      {
        actorScope: 'PLATFORM',
        platformUserId: id,
        warehouseId,
        action: 'putaway.read',
      },
      'A%_',
    );
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'ORCA_ACCOUNTANT',
    'WMS',
    'UNKNOWN',
  ] as const)('denies %s', async (role) => {
    iam.authenticate.mockResolvedValue(
      role.startsWith('SELLER')
        ? { ...seller, roles: [role] }
        : principal(role as AuthPrincipal['roles'][number]),
    );
    expect((await post(input)).status).toBe(403);
    expect(stock.relocate).not.toHaveBeenCalled();
  });
  it('denies missing warehouse membership and mixed role scope', async () => {
    for (const change of [
      { warehouseIds: [] },
      { roles: ['WAREHOUSE_STAFF', 'SELLER_OWNER'] },
    ]) {
      iam.authenticate.mockResolvedValue({
        ...principal('WAREHOUSE_STAFF'),
        ...change,
      });
      expect((await post(input)).status).toBe(403);
    }
  });
  it.each([
    { tenantId: id },
    { actorId: id },
    { stockState: 'SELLABLE' },
    { sourceStockId: id },
    { qty: 0 },
    { qty: 1.5 },
    { qty: 2147483647 },
    { expectedVersion: 0 },
    { toBinId: 'bad' },
    { operationKey: 'bad' },
    { fromBinScan: '' },
    { lotScan: 'x'.repeat(129) },
    { reason: 'ab' },
    { reason: 'x'.repeat(501) },
  ])('rejects forged or invalid physical input %j', async (change) => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    expect((await post({ ...input, ...change })).status).toBe(400);
    expect(stock.relocate).not.toHaveBeenCalled();
  });
  it('rejects invalid cursor and oversized destination search', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_MANAGER'));
    expect((await fetch(`${url}${path}?cursor=bad`, { headers })).status).toBe(
      400,
    );
    expect(
      (
        await fetch(`${url}${path}/${id}/bins?search=${'x'.repeat(65)}`, {
          headers,
        })
      ).status,
    ).toBe(400);
  });
  it('requires authentication before any physical effects', async () => {
    expect(
      (
        await fetch(`${url}${path}/${id}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input),
        })
      ).status,
    ).toBe(401);
    expect(stock.relocate).not.toHaveBeenCalled();
  });
});
