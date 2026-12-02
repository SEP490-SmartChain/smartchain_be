import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  AuthGuard,
  OrcaActionGuard,
  IamService,
  type AuthPrincipal,
} from '@orca/iam';
import { SellerWithdrawalService } from '@orca/orders';
import { SellerWithdrawalController } from './seller-withdrawal.controller';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';

const id = '00000000-0000-4000-8000-000000000001';
const owner: AuthPrincipal = {
  userId: id,
  tenantId: id,
  actorScope: 'TENANT',
  sessionId: id,
  email: 'synthetic@example.test',
  fullName: 'Synthetic Owner',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
  warehouseIds: [],
};
describe('SellerWithdrawalController HTTP contract', () => {
  let app: INestApplication, base: string;
  const iam = { authenticate: jest.fn() },
    service = {
      create: jest.fn(),
      registerAddress: jest.fn(),
      options: jest.fn(),
      locations: jest.fn(),
    };
  const input = {
    clientRequestId: id,
    warehouseId: id,
    productId: id,
    lotId: id,
    qty: 1,
    addressVersion: 1,
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [SellerWithdrawalController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: SellerWithdrawalService, useValue: service },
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
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/orders/withdrawals`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(owner);
    service.create.mockResolvedValue({ orderId: id, status: 'VALIDATED' });
  });
  const send = (body: unknown, token = true) =>
    fetch(base, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: 'Bearer synthetic' } : {}),
      },
      body: JSON.stringify(body),
    });
  it('accepts Owner with server-derived seller scope and the asynchronous status', async () => {
    const response = await send(input);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { orderId: id, status: 'VALIDATED' },
    });
    expect(service.create).toHaveBeenCalledWith(
      {
        actorScope: 'TENANT',
        sellerUserId: id,
        tenantId: id,
        action: 'withdrawal.create',
      },
      input,
    );
  });
  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'SELLER_STAFF',
  ])('denies %s without invoking withdrawal', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...owner,
      roles: [role],
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? id : null,
    });
    expect((await send(input)).status).toBe(403);
    expect(service.create).not.toHaveBeenCalled();
  });
  it('denies an unauthenticated request', async () => {
    expect((await send(input, false)).status).toBe(401);
    expect(service.create).not.toHaveBeenCalled();
  });
  it.each([
    { tenantId: id },
    { recipientAddress: 'Different address' },
    { codAmount: '1000' },
    { qty: 0 },
    { addressVersion: 0 },
    { clientRequestId: 'bad' },
  ])('rejects forged or invalid command %p before service', async (change) => {
    expect((await send({ ...input, ...change })).status).toBe(400);
    expect(service.create).not.toHaveBeenCalled();
  });
  it('bounds cursor inputs and requires Owner for registered address updates', async () => {
    const response = await fetch(`${base}/options?cursor=bad`, {
      headers: { authorization: 'Bearer synthetic' },
    });
    expect(response.status).toBe(400);
    expect(service.options).not.toHaveBeenCalled();
    iam.authenticate.mockResolvedValue({ ...owner, roles: ['SELLER_STAFF'] });
    expect(
      (
        await fetch(`${base}/address`, {
          method: 'PUT',
          headers: {
            authorization: 'Bearer synthetic',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            recipientName: 'Synthetic',
            recipientPhone: '0900000000',
            address: 'Registered street',
            provinceCode: '01',
            wardCode: '00001',
            expectedVersion: 0,
          }),
        })
      ).status,
    ).toBe(403);
    expect(service.registerAddress).not.toHaveBeenCalled();
  });
  it('defaults includeSuggestedAddress to false and forwards explicit opt-in true', async () => {
    service.options.mockResolvedValue({
      address: null,
      items: [],
      nextCursor: null,
    });
    const legacyRes = await fetch(`${base}/options`, {
      headers: { authorization: 'Bearer synthetic' },
    });
    expect(legacyRes.status).toBe(200);
    expect(service.options).toHaveBeenLastCalledWith(
      {
        actorScope: 'TENANT',
        sellerUserId: id,
        tenantId: id,
        action: 'withdrawal.create',
      },
      undefined,
      false,
    );

    const optInRes = await fetch(
      `${base}/options?includeSuggestedAddress=true`,
      {
        headers: { authorization: 'Bearer synthetic' },
      },
    );
    expect(optInRes.status).toBe(200);
    expect(service.options).toHaveBeenLastCalledWith(
      {
        actorScope: 'TENANT',
        sellerUserId: id,
        tenantId: id,
        action: 'withdrawal.create',
      },
      undefined,
      true,
    );

    const badRes = await fetch(`${base}/options?includeSuggestedAddress=yes`, {
      headers: { authorization: 'Bearer synthetic' },
    });
    expect(badRes.status).toBe(400);
  });
});
