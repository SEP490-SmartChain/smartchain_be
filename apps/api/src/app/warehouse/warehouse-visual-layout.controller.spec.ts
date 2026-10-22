import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { WarehouseVisualLayoutService } from '@orca/catalog';
import {
  AuthGuard,
  OrcaActionGuard,
  IamService,
  type AuthPrincipal,
} from '@orca/iam';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { WarehouseVisualLayoutController } from './warehouse-visual-layout.controller';

const warehouseId = '00000000-0000-4000-8000-000000000030';
const userId = '00000000-0000-4000-8000-000000000001';
const actor: AuthPrincipal = {
  userId,
  tenantId: null,
  actorScope: 'PLATFORM',
  sessionId: userId,
  email: 'visual@example.test',
  fullName: 'Synthetic Manager',
  phone: null,
  avatarUrl: null,
  roles: ['WAREHOUSE_MANAGER'],
  permissions: [],
  warehouseIds: [warehouseId],
};
const body = {
  expectedRevision: 0,
  plan: { schemaVersion: 1, width: 32, depth: 32, zones: [], bins: [] },
};
describe('visual warehouse layout HTTP', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const layout = { read: jest.fn(), save: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [WarehouseVisualLayoutController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: WarehouseVisualLayoutService, useValue: layout },
        I18nMessageService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: OrcaActionGuard },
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
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/warehouses/${warehouseId}/visual-layout`;
  });
  afterAll(async () => app.close());
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(actor);
    layout.read.mockResolvedValue({ revision: 0, plan: null, savedAt: null });
    layout.save.mockResolvedValue({
      revision: 1,
      plan: body.plan,
      savedAt: new Date('2026-10-21T00:00:00Z'),
    });
  });
  const request = (method = 'GET', value?: unknown, auth = true) =>
    fetch(url, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(auth ? { authorization: 'Bearer synthetic-test' } : {}),
      },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    });
  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
  ])('enforces read/write permissions for %s', async (role) => {
    const seller = role.startsWith('SELLER');
    iam.authenticate.mockResolvedValue({
      ...actor,
      roles: [role],
      actorScope: seller ? 'TENANT' : 'PLATFORM',
      tenantId: seller ? userId : null,
    });
    expect((await request()).status).toBe(
      ['ORCA_ADMIN', 'WAREHOUSE_MANAGER'].includes(role) ? 200 : 403,
    );
    expect((await request('POST', body)).status).toBe(
      role === 'WAREHOUSE_MANAGER' ? 200 : 403,
    );
  });
  it('derives scope from the authenticated actor and warehouse URL only', async () => {
    expect((await request('POST', body)).status).toBe(200);
    expect(layout.save.mock.calls[0]?.slice(0, 2)).toEqual([
      {
        actorScope: 'PLATFORM',
        platformUserId: userId,
        warehouseId,
        action: 'warehouse_layout.update',
      },
      warehouseId,
    ]);
  });
  it.each([
    { ...actor, warehouseIds: [] },
    { ...actor, roles: ['ORCA_ADMIN', 'SELLER_OWNER'] },
    { ...actor, roles: ['ADMIN'] },
    { ...actor, actorScope: undefined },
  ])(
    'denies missing assignment, mixed, legacy and missing scope',
    async (principal) => {
      iam.authenticate.mockResolvedValue(principal);
      expect((await request('POST', body)).status).toBe(403);
      expect(layout.save).not.toHaveBeenCalled();
    },
  );
  it('requires authentication', async () => {
    expect((await request('GET', undefined, false)).status).toBe(401);
  });
  it.each([
    { ...body, tenantId: userId },
    { expectedRevision: 0 },
    { ...body, plan: null },
    { ...body, expectedRevision: -1 },
    { ...body, plan: { ...body.plan, extra: true } },
    {
      ...body,
      plan: { ...body.plan, bins: [{ binId: userId, x: 0.5, z: 0 }] },
    },
  ])('rejects malformed nested DTOs and identity injection', async (value) => {
    expect((await request('POST', value)).status).toBe(400);
    expect(layout.save).not.toHaveBeenCalled();
  });
});
