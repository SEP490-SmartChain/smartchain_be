import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import { ReceiptDiscrepancyService } from '@smartchain/inventory';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ReceiptDiscrepancyController } from './receipt-discrepancy.controller';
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
describe('UC-40 discrepancy HTTP validation and role contract', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const discrepancies = { get: jest.fn(), report: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ReceiptDiscrepancyController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: ReceiptDiscrepancyService, useValue: discrepancies },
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
    discrepancies.get.mockResolvedValue({ items: [] });
    discrepancies.report.mockResolvedValue({ id, status: 'OPEN' });
  });
  const path = `/warehouses/${warehouseId}/asns/${id}/receiving/discrepancies`;
  const input = {
    operationKey: id,
    expectedVersion: 3,
    inboundLineId: id,
    discrepancyType: 'SHORT',
    reason: 'Physical short',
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
  it('derives the Staff actor and selected warehouse action from authentication', async () => {
    staff();
    expect((await post(input)).status).toBe(200);
    expect(discrepancies.report).toHaveBeenCalledWith(id, input, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'asn_discrepancy.create',
    });
  });
  it.each([
    { operationKey: 'bad' },
    { expectedVersion: 0 },
    { expectedVersion: '3' },
    { expectedVersion: 1.5 },
    { expectedVersion: 2147483647 },
    { inboundLineId: 'bad' },
    { receivingRecordId: null },
    { discrepancyType: 'APPROVED' },
    { reason: '' },
    { reason: null },
    { reason: 'x'.repeat(1001) },
    { qty: 999 },
    { photoIds: [id] },
    { status: 'APPROVED' },
    { sourceRef: 'count:fake:SHORT' },
    { payloadHash: 'a'.repeat(64) },
    { tenantId: id },
    { warehouseId: id },
    { reportedByPlatformUserId: id },
  ])('rejects malformed or forged report %j', async (changed) => {
    staff();
    expect((await post({ ...input, ...changed })).status).toBe(400);
    expect(discrepancies.report).not.toHaveBeenCalled();
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'WAREHOUSE_MANAGER',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'ORCA_ACCOUNTANT',
    'MANAGER',
  ])('denies report creation for %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: role.startsWith('SELLER_') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER_') ? id : null,
      roles: [role],
      warehouseIds: [warehouseId],
    });
    expect((await post(input)).status).toBe(403);
    expect(discrepancies.report).not.toHaveBeenCalled();
  });
  it('allows assigned Manager read but no creation, and denies missing assignment or mixed identity', async () => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [warehouseId],
    });
    expect((await fetch(`${url}${path}`, { headers })).status).toBe(200);
    expect(discrepancies.get).toHaveBeenCalledWith(id, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'asn_discrepancy.read',
    });
    staff();
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_STAFF'],
      warehouseIds: [],
    });
    expect((await post(input)).status).toBe(403);
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: 'PLATFORM',
      tenantId: id,
      roles: ['WAREHOUSE_STAFF', 'SELLER_OWNER'],
      warehouseIds: [warehouseId],
    });
    expect((await post(input)).status).toBe(403);
  });
  it('requires authentication and valid ASN identity', async () => {
    expect((await fetch(`${url}${path}`)).status).toBe(401);
    staff();
    expect(
      (
        await fetch(`${url}${path.replace(`/asns/${id}/`, `/asns/bad/`)}`, {
          headers,
        })
      ).status,
    ).toBe(400);
  });
});
