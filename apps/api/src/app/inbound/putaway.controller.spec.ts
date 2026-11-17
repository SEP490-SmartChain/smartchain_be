import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  AuthGuard,
  IamService,
  PlatformStaffService,
  type AuthPrincipal,
} from '@orca/iam';
import { PutawayConfirmationService } from '@orca/inventory';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PutawayController } from './putaway.controller';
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
describe('SS-1078 assigned putaway HTTP validation and roles', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const stock = {
    list: jest.fn(),
    waiting: jest.fn(),
    assign: jest.fn(),
    confirm: jest.fn(),
  };
  const staffService = { putawayOptions: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PutawayController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: PutawayConfirmationService, useValue: stock },
        { provide: PlatformStaffService, useValue: staffService },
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
    stock.waiting.mockResolvedValue({ items: [], nextCursor: null });
    iam.authenticate.mockResolvedValue(seller);
    stock.list.mockResolvedValue({
      items: [],
      moreTasks: false,
      nextCursor: null,
    });
    stock.assign.mockResolvedValue({
      taskId: id,
      version: 2,
      status: 'ASSIGNED',
      confirmedQty: 0,
      assigneeId: id,
    });
    stock.confirm.mockResolvedValue({
      taskId: id,
      version: 3,
      status: 'COMPLETED',
      confirmedQty: 7,
      assigneeId: id,
    });
    staffService.putawayOptions.mockResolvedValue([]);
  });

  const path = `/warehouses/${warehouseId}/putaway`;
  const assignment = { operationKey: id, expectedVersion: 1, assigneeId: id };
  const confirmation = {
    operationKey: id,
    expectedVersion: 2,
    fromBinScan: 'RC-1',
    toBinScan: 'ST-1',
    skuScan: 'SKU-1',
    lotScan: 'LOT-1',
    qty: 7,
  };
  const post = (endpoint: string, body: unknown) =>
    fetch(`${url}${path}/${id}/${endpoint}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  const principal = (role: AuthPrincipal['roles'][number]): AuthPrincipal => ({
    ...seller,
    actorScope: 'PLATFORM',
    tenantId: null,
    roles: [role],
    warehouseIds: [warehouseId],
  });
  it('allows Staff task listing and assigns authenticated context only', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    expect((await fetch(`${url}${path}`, { headers })).status).toBe(200);
    expect(stock.list).toHaveBeenCalledWith(
      {
        actorScope: 'PLATFORM',
        platformUserId: id,
        warehouseId,
        action: 'putaway.read',
      },
      undefined,
    );
  });
  it.each(['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'] as const)(
    '%s reads waiting receipts through its assigned ASN read scope',
    async (role) => {
      iam.authenticate.mockResolvedValue(principal(role));
      expect(
        (await fetch(`${url}${path}/waiting?cursor=${id}`, { headers })).status,
      ).toBe(200);
      expect(stock.waiting).toHaveBeenCalledWith(
        {
          actorScope: 'PLATFORM',
          platformUserId: id,
          warehouseId,
          action: 'asn.read',
        },
        id,
      );
    },
  );
  it('rejects invalid waiting queries and revoked warehouse assignment', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    for (const query of ['cursor=bad', `tenantId=${id}`]) {
      expect(
        (await fetch(`${url}${path}/waiting?${query}`, { headers })).status,
      ).toBe(400);
    }
    iam.authenticate.mockResolvedValue({
      ...principal('WAREHOUSE_STAFF'),
      warehouseIds: [],
    });
    expect((await fetch(`${url}${path}/waiting`, { headers })).status).toBe(
      403,
    );
    expect(stock.waiting).not.toHaveBeenCalled();
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'ORCA_ACCOUNTANT',
  ] as const)('denies %s on the waiting receipt read model', async (role) => {
    iam.authenticate.mockResolvedValue(
      role.startsWith('SELLER')
        ? { ...seller, roles: [role] }
        : principal(role),
    );
    expect((await fetch(`${url}${path}/waiting`, { headers })).status).toBe(
      403,
    );
    expect(stock.waiting).not.toHaveBeenCalled();
  });
  it('Manager assigns Staff through the scoped action', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_MANAGER'));
    expect((await post('assignment', assignment)).status).toBe(200);
    expect(stock.assign).toHaveBeenCalledWith(id, assignment, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'putaway.update',
    });
  });
  it('Staff confirms through the existing inventory action', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    expect((await post('confirmation', confirmation)).status).toBe(200);
    expect(stock.confirm).toHaveBeenCalledWith(id, confirmation, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'inventory.update',
    });
  });
  it('accepts only the actual destination code and command identity for assigned Staff', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    const { operationKey, expectedVersion, toBinScan } = confirmation;
    const input = { operationKey, expectedVersion, toBinScan };
    expect((await post('confirmation', input)).status).toBe(200);
    expect(stock.confirm).toHaveBeenCalledWith(
      id,
      expect.objectContaining(input),
      expect.objectContaining({ action: 'inventory.update' }),
    );
  });
  it('Manager does not gain Staff confirmation authority', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_MANAGER'));
    expect((await post('confirmation', confirmation)).status).toBe(403);
    expect(stock.confirm).not.toHaveBeenCalled();
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'ORCA_ACCOUNTANT',
    'WMS',
    'UNKNOWN',
  ] as const)('denies %s on physical confirmation', async (role) => {
    iam.authenticate.mockResolvedValue(
      role === 'SELLER_OWNER' || role === 'SELLER_STAFF'
        ? { ...seller, roles: [role] }
        : principal(role as AuthPrincipal['roles'][number]),
    );
    expect((await post('confirmation', confirmation)).status).toBe(403);
    expect(stock.confirm).not.toHaveBeenCalled();
  });
  it('denies stale warehouse membership from authenticated identity', async () => {
    iam.authenticate.mockResolvedValue({
      ...principal('WAREHOUSE_STAFF'),
      warehouseIds: [],
    });
    expect((await post('confirmation', confirmation)).status).toBe(403);
  });
  it('denies mixed scope roles', async () => {
    iam.authenticate.mockResolvedValue({
      ...principal('WAREHOUSE_STAFF'),
      roles: ['WAREHOUSE_STAFF', 'SELLER_OWNER'],
    });
    expect((await post('confirmation', confirmation)).status).toBe(403);
  });
  it.each([
    { tenantId: id },
    { actorId: id },
    { status: 'COMPLETED' },
    { confirmedQty: 7 },
    { qty: 0 },
    { qty: 1.5 },
    { qty: 2147483647 },
    { operationKey: 'bad' },
    { expectedVersion: 0 },
    { fromBinScan: '' },
    { toBinScan: null },
    { skuScan: null },
    { lotScan: 'x'.repeat(129) },
  ])('refuses forged/invalid physical input %j', async (change) => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    expect(
      (await post('confirmation', { ...confirmation, ...change })).status,
    ).toBe(400);
    expect(stock.confirm).not.toHaveBeenCalled();
  });
  it('Staff cannot list other staff accounts', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    expect((await fetch(`${url}${path}/staff`, { headers })).status).toBe(403);
    expect(staffService.putawayOptions).not.toHaveBeenCalled();
  });
  it('Manager reads minimal assigned Staff through the IAM public API', async () => {
    const actor = principal('WAREHOUSE_MANAGER');
    iam.authenticate.mockResolvedValue(actor);
    expect((await fetch(`${url}${path}/staff`, { headers })).status).toBe(200);
    expect(staffService.putawayOptions).toHaveBeenCalledWith(
      actor,
      warehouseId,
    );
  });
  it('invalid cursor cannot reach domain', async () => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    expect((await fetch(`${url}${path}?cursor=bad`, { headers })).status).toBe(
      400,
    );
    expect(stock.list).not.toHaveBeenCalled();
  });
  it('missing authentication never posts', async () => {
    const response = await fetch(`${url}${path}/${id}/confirmation`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(confirmation),
    });
    expect(response.status).toBe(401);
    expect(stock.confirm).not.toHaveBeenCalled();
  });
});
