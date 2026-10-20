import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { ReceiptCartonService } from '@orca/inventory';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ReceiptCartonController } from './receipt-carton.controller';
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
describe('SS-1073 carton confirmation HTTP validation and role contract', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const cartons = { get: jest.fn(), confirm: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ReceiptCartonController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: ReceiptCartonService, useValue: cartons },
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
    cartons.get.mockResolvedValue({ items: [] });
    cartons.confirm.mockResolvedValue({
      id,
      reviewId: id,
      actualCartonCount: 3,
      reason: 'Counted physical cartons',
      confirmedAt: new Date('2026-10-20T00:00:00Z'),
    });
  });
  const path = `/warehouses/${warehouseId}/asns/${id}/receiving/cartons`;
  const input = {
    operationKey: id,
    expectedVersion: 4,
    actualCartonCount: 3,
    reason: 'Counted physical cartons',
  };
  const manager = () =>
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [warehouseId],
    });
  const post = (body: unknown) =>
    fetch(`${url}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  it('derives the Manager action and warehouse from authenticated identity', async () => {
    manager();
    const response = await post(input);
    expect(response.status).toBe(200);
    expect(cartons.confirm).toHaveBeenCalledWith(id, input, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'asn_review.create',
    });
    expect(await response.json()).toMatchObject({
      success: true,
      data: { actualCartonCount: 3, reason: 'Counted physical cartons' },
    });
  });
  it.each([
    { operationKey: 'bad' },
    { expectedVersion: 0 },
    { expectedVersion: 2147483647 },
    { expectedVersion: '4' },
    { actualCartonCount: '3' },
    { actualCartonCount: -1 },
    { actualCartonCount: 1.5 },
    { actualCartonCount: 1000001 },
    { reason: '' },
    { reason: 'x'.repeat(1001) },
    { contractId: id },
    { unitPriceVnd: '0' },
    { acceptedQty: 7 },
    { actorId: id },
    { tenantId: id },
    { notificationState: 'SENT' },
  ])('rejects invalid or injected decision fields %j', async (changes) => {
    manager();
    expect((await post({ ...input, ...changes })).status).toBe(400);
    expect(cartons.confirm).not.toHaveBeenCalled();
  });
  it.each([
    'WAREHOUSE_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ADMIN',
  ])('denies approval by %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? id : null,
      roles: [role],
      warehouseIds: [warehouseId],
    });
    expect((await post(input)).status).toBe(403);
    expect(cartons.confirm).not.toHaveBeenCalled();
  });
  it('rejects a mixed-scope identity and unassigned Manager', async () => {
    manager();
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER', 'SELLER_OWNER'],
      warehouseIds: [warehouseId],
    });
    expect((await post(input)).status).toBe(403);
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [],
    });
    expect((await post(input)).status).toBe(403);
  });
  it.each(['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'])(
    'allows scoped evidence read by %s',
    async (role) => {
      iam.authenticate.mockResolvedValue({
        ...seller,
        actorScope: 'PLATFORM',
        tenantId: null,
        roles: [role],
        warehouseIds: [warehouseId],
      });
      expect((await fetch(`${url}${path}`, { headers })).status).toBe(200);
      expect(cartons.get).toHaveBeenCalledWith(id, {
        actorScope: 'PLATFORM',
        platformUserId: id,
        warehouseId,
        action: 'asn_review.read',
      });
    },
  );
  it('denies missing authentication', async () => {
    expect(
      (
        await fetch(`${url}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input),
        })
      ).status,
    ).toBe(401);
  });
});
