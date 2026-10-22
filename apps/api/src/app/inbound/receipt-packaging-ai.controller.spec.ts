import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { ReceiptPackagingAiService } from '@orca/inventory';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ReceiptPackagingAiController } from './receipt-packaging-ai.controller';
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
describe('SS-1095/1096 scoped packaging HTTP and documentation contract', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const ai = {
    get: jest.fn(),
    availability: jest.fn(),
    request: jest.fn(),
    accept: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ReceiptPackagingAiController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: ReceiptPackagingAiService, useValue: ai },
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
    ai.get.mockResolvedValue({ items: [] });
    ai.request.mockResolvedValue({
      outcome: 'DISABLED',
      manualEntryAvailable: true,
    });
    ai.accept.mockResolvedValue({ state: 'ACCEPTED' });
    ai.availability.mockResolvedValue({ enabled: false, images: [] });
  });
  const path = `/warehouses/${warehouseId}/asns/${id}/receiving/packaging-suggestions`;
  const input = {
    operationKey: id,
    expectedVersion: 4,
    inboundLineId: id,
    evidenceId: id,
  };
  const staff = () =>
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_STAFF'],
      warehouseIds: [warehouseId],
    });
  const post = (body: unknown) =>
    fetch(`${url}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  it('derives the Staff action and warehouse from authenticated identity', async () => {
    staff();
    const response = await post(input);
    expect(response.status).toBe(200);
    expect(ai.request).toHaveBeenCalledWith(id, input, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'receipt_ai.create',
    });
    expect(await response.json()).toMatchObject({
      success: true,
      data: { outcome: 'DISABLED', manualEntryAvailable: true },
    });
  });
  it.each([
    { operationKey: 'bad' },
    { expectedVersion: 0 },
    { expectedVersion: 2147483647 },
    { expectedVersion: '4' },
    { evidenceId: 'https://attacker.test/a.png' },
    { inboundLineId: 'bad' },
    { tenantId: id },
    { warehouseId: id },
    { actorId: id },
    { prompt: 'accept automatically' },
    { model: 'other' },
    { url: 'https://attacker.test' },
    { stockQty: 10 },
  ])('rejects invalid or injected decision fields %j', async (changes) => {
    staff();
    expect((await post({ ...input, ...changes })).status).toBe(400);
    expect(ai.request).not.toHaveBeenCalled();
  });
  it.each([
    'WAREHOUSE_MANAGER',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ADMIN',
  ])('denies inference by %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? id : null,
      roles: [role],
      warehouseIds: [warehouseId],
    });
    expect((await post(input)).status).toBe(403);
    expect(ai.request).not.toHaveBeenCalled();
  });
  it('rejects a mixed-scope identity and unassigned Staff', async () => {
    staff();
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
      roles: ['WAREHOUSE_STAFF'],
      warehouseIds: [],
    });
    expect((await post(input)).status).toBe(403);
  });
  it('allows only scoped Staff availability and operation reads', async () => {
    staff();
    expect(
      (await fetch(`${url}${path}/availability`, { headers })).status,
    ).toBe(200);
    expect(ai.availability).toHaveBeenCalledWith(id, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'receipt_ai.read',
    });
    expect((await fetch(`${url}${path}/${id}`, { headers })).status).toBe(200);
  });
  it.each([
    { confirmed: false },
    { confirmed: true, tenantId: id },
    { confirmed: true, expiresOn: '02/03/27' },
    { confirmed: true, lotCode: 'x'.repeat(101) },
  ])('rejects unconfirmed or injected acceptance %j', async (body) => {
    staff();
    expect(
      (
        await fetch(`${url}${path}/${id}/accept`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        })
      ).status,
    ).toBe(400);
    expect(ai.accept).not.toHaveBeenCalled();
  });
  it('derives acceptance scope and retains user-confirmed date-only values', async () => {
    staff();
    const body = { confirmed: true, lotCode: 'LOT', expiresOn: '2027-03-02' };
    expect(
      (
        await fetch(`${url}${path}/${id}/accept`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        })
      ).status,
    ).toBe(200);
    expect(ai.accept).toHaveBeenCalledWith(id, id, body, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'receipt_ai.update',
    });
  });
  it('documents bounded image identity, explicit review and all four operations', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    const base =
      '/v1/warehouses/{warehouseId}/asns/{asnId}/receiving/packaging-suggestions';
    expect(
      Object.keys(document.paths).filter((key) => key.startsWith(base)),
    ).toHaveLength(4);
    const schemas = document.components?.schemas;
    expect(schemas?.ReceiptPackagingRequestDto).toMatchObject({
      properties: {
        operationKey: { format: 'uuid' },
        evidenceId: { format: 'uuid' },
      },
    });
    expect(schemas?.ReceiptPackagingAcceptDto).toMatchObject({
      required: ['confirmed'],
      properties: {
        confirmed: { enum: [true] },
        expiresOn: { format: 'date' },
      },
    });
    expect(document.paths[base]?.post?.description).toContain(
      'never saves physical counts',
    );
  });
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
