import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import { ReceiptNotificationService } from '@smartchain/inventory';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ReceiptNotificationController } from './receipt-notification.controller';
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
describe('SS-1073 receipt-notification HTTP scope and validation', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const notices = {
    pending: jest.fn(),
    get: jest.fn(),
    claim: jest.fn(),
    outcome: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ReceiptNotificationController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: ReceiptNotificationService, useValue: notices },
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
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/asn-notifications`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(seller);
    notices.pending.mockResolvedValue({ items: [] });
    notices.get.mockResolvedValue({ id, status: 'PENDING' });
    notices.claim.mockResolvedValue({ id, shouldSend: true });
    notices.outcome.mockResolvedValue({ id, status: 'UNKNOWN' });
  });
  const post = (suffix: string, input: unknown) =>
    fetch(`${url}/${id}/${suffix}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
    });
  it('derives Owner/seller/action from authentication and returns the normal envelope', async () => {
    const response = await post('claim', { claimRef: id });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { id, shouldSend: true },
      meta: { path: `/v1/asn-notifications/${id}/claim` },
    });
    expect(notices.claim).toHaveBeenCalledWith(
      id,
      { claimRef: id },
      {
        actorScope: 'TENANT',
        sellerUserId: id,
        tenantId: id,
        action: 'asn_notification.update',
      },
    );
  });
  it.each([
    { claimRef: 'bad' },
    { claimRef: id, tenantId: id },
    { claimRef: id, recipient: 'other@example.test' },
    { claimRef: id, acceptedQty: 3 },
    { claimRef: id, actorId: id },
  ])('rejects client authority or malformed claims %j', async (input) => {
    expect((await post('claim', input)).status).toBe(400);
    expect(notices.claim).not.toHaveBeenCalled();
  });
  it.each([
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'ADMIN',
  ])('denies %s from notification endpoints', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? id : null,
      roles: [role],
      warehouseIds: [warehouseId],
    });
    expect((await fetch(url, { headers })).status).toBe(403);
    expect((await post('claim', { claimRef: id })).status).toBe(403);
    expect(notices.claim).not.toHaveBeenCalled();
    expect(notices.pending).not.toHaveBeenCalled();
  });
  it('reads a bounded recovery list and notice without client-supplied seller context', async () => {
    expect((await fetch(url, { headers })).status).toBe(200);
    expect((await fetch(`${url}/${id}`, { headers })).status).toBe(200);
    expect(notices.get).toHaveBeenCalledWith(id, {
      actorScope: 'TENANT',
      sellerUserId: id,
      tenantId: id,
      action: 'asn_notification.read',
    });
  });
  it.each([
    { claimRef: id, status: 'PENDING' },
    { claimRef: id, status: 'DELIVERED', lastError: 'private token' },
    { claimRef: 'bad', status: 'UNKNOWN' },
  ])('rejects resets or raw provider error input %j', async (input) => {
    expect((await post('outcome', input)).status).toBe(400);
    expect(notices.outcome).not.toHaveBeenCalled();
  });
  it('accepts an uncertain outcome without granting stock or finance writes', async () => {
    expect(
      (await post('outcome', { claimRef: id, status: 'UNKNOWN' })).status,
    ).toBe(200);
    expect(notices.outcome).toHaveBeenCalledWith(
      id,
      { claimRef: id, status: 'UNKNOWN' },
      expect.objectContaining({ action: 'asn_notification.update' }),
    );
  });
  it('rejects mixed identities and unauthenticated callers', async () => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      roles: ['SELLER_OWNER', 'WAREHOUSE_STAFF'],
    });
    expect((await post('claim', { claimRef: id })).status).toBe(403);
    expect((await fetch(url)).status).toBe(401);
  });
});
