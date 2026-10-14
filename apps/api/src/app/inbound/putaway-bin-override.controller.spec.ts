import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import { PutawayBinOverrideService } from '@smartchain/inventory';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PutawayBinOverrideController } from './putaway-bin-override.controller';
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
describe('SS-1304 Manager suggested-bin HTTP contract', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const stock = {
    options: jest.fn(),
    history: jest.fn(),
    overrideBin: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PutawayBinOverrideController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: PutawayBinOverrideService, useValue: stock },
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
    stock.options.mockResolvedValue({
      taskId: id,
      version: 1,
      items: [],
      moreBins: false,
    });
    stock.history.mockResolvedValue([]);
    stock.overrideBin.mockResolvedValue({ taskId: id, version: 2 });
  });
  const path = `/warehouses/${warehouseId}/putaway/${id}`;
  const input = {
    operationKey: id,
    expectedVersion: 1,
    toBinId: warehouseId,
    reason: 'Safe handling aisle',
  };
  const post = (body: unknown, auth = true) =>
    fetch(`${url}${path}/bin-override`, {
      method: 'POST',
      headers: auth ? headers : { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  const principal = (role: AuthPrincipal['roles'][number]): AuthPrincipal => ({
    ...seller,
    actorScope: 'PLATFORM',
    tenantId: null,
    roles: [role],
    warehouseIds: [warehouseId],
  });
  it('passes only authenticated warehouse/Manager scope and user intent', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_MANAGER'));
    expect((await post(input)).status).toBe(200);
    expect(stock.overrideBin).toHaveBeenCalledWith(id, input, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'putaway.update',
    });
    expect(
      (await fetch(`${url}${path}/bin-options?search=ST`, { headers })).status,
    ).toBe(200);
    expect(stock.options).toHaveBeenCalledWith(
      id,
      {
        actorScope: 'PLATFORM',
        platformUserId: id,
        warehouseId,
        action: 'putaway.update',
      },
      'ST',
    );
    expect(
      (await fetch(`${url}${path}/bin-overrides`, { headers })).status,
    ).toBe(200);
  });
  it.each([
    'WAREHOUSE_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
    'UNKNOWN',
  ] as const)('denies %s across decision, options and audit', async (role) => {
    iam.authenticate.mockResolvedValue(
      role.startsWith('SELLER')
        ? { ...seller, roles: [role as AuthPrincipal['roles'][number]] }
        : principal(role as AuthPrincipal['roles'][number]),
    );
    expect((await post(input)).status).toBe(403);
    for (const route of ['bin-options', 'bin-overrides'])
      expect((await fetch(`${url}${path}/${route}`, { headers })).status).toBe(
        403,
      );
    expect(stock.overrideBin).not.toHaveBeenCalled();
  });
  it.each([
    { tenantId: id },
    { actorId: id },
    { status: 'COMPLETED' },
    { expectedVersion: 0 },
    { expectedVersion: 1.5 },
    { expectedVersion: 2147483647 },
    { toBinId: 'bad' },
    { reason: 'ab' },
    { reason: 'x'.repeat(501) },
    { operationKey: 'bad' },
  ])('rejects forged/invalid request %j', async (change) => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_MANAGER'));
    expect((await post({ ...input, ...change })).status).toBe(400);
    expect(stock.overrideBin).not.toHaveBeenCalled();
  });
  it('denies missing auth, revoked membership and mixed scope roles', async () => {
    expect((await post(input, false)).status).toBe(401);
    for (const change of [
      { warehouseIds: [] },
      { roles: ['WAREHOUSE_MANAGER', 'SELLER_OWNER'] },
    ]) {
      iam.authenticate.mockResolvedValue({
        ...principal('WAREHOUSE_MANAGER'),
        ...change,
      });
      expect((await post(input)).status).toBe(403);
    }
  });
  it('bounds query and rejects unknown query fields', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_MANAGER'));
    for (const query of ['search=' + 'x'.repeat(65), 'tenantId=' + id])
      expect(
        (await fetch(`${url}${path}/bin-options?${query}`, { headers })).status,
      ).toBe(400);
    expect(stock.options).not.toHaveBeenCalled();
  });
});
