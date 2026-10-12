import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import { ReceiptInspectionService } from '@smartchain/inventory';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ReceiptInspectionController } from './receipt-inspection.controller';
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
describe('UC-39 QC HTTP validation and role contract', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const inspections = { get: jest.fn(), propose: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ReceiptInspectionController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: ReceiptInspectionService, useValue: inspections },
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
    inspections.get.mockResolvedValue({ items: [] });
    inspections.propose.mockResolvedValue({ id, status: 'PROPOSED' });
  });

  const path = `/warehouses/${warehouseId}/asns/${id}/receiving/records/${id}/inspections`;
  const input = {
    operationKey: id,
    expectedVersion: 2,
    acceptedQty: 7,
    quarantinedQty: 0,
    rejectedQty: 0,
    reasonCode: 'NONE',
    reason: '',
    photoIds: [],
  };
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
    expect(inspections.propose).toHaveBeenCalledWith(id, id, input, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'asn_qc.create',
    });
  });
  it.each([
    { operationKey: 'bad' },
    { expectedVersion: 0 },
    { expectedVersion: '2' },
    { acceptedQty: -1 },
    { acceptedQty: 0.5 },
    { acceptedQty: 1000001 },
    { acceptedQty: '7' },
    { reasonCode: 'APPROVED' },
    { reason: null },
    { reason: 'x'.repeat(1001) },
    { photoIds: [id, id] },
    { photoIds: ['bad'] },
    { photoIds: Array(11).fill(id) },
    { tenantId: id },
    { status: 'APPROVED' },
    { approvedByPlatformUserId: id },
    { evidenceKey: 'private' },
    { payloadHash: 'a'.repeat(64) },
  ])('rejects invalid or forged QC input %j', async (changed) => {
    staff();
    expect((await post({ ...input, ...changed })).status).toBe(400);
    expect(inspections.propose).not.toHaveBeenCalled();
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
  ])('denies %s submitting Staff QC', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? id : null,
      roles: [role],
      warehouseIds: [warehouseId],
    });
    expect((await post(input)).status).toBe(403);
    expect(inspections.propose).not.toHaveBeenCalled();
  });
  it('allows assigned Manager read only', async () => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [warehouseId],
    });
    expect((await fetch(`${url}${path}`, { headers })).status).toBe(200);
    expect(inspections.get).toHaveBeenCalledWith(id, id, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'asn_qc.read',
    });
    expect((await post(input)).status).toBe(403);
  });
  it.each([
    { roles: ['WAREHOUSE_STAFF', 'SELLER_OWNER'] },
    { roles: ['MANAGER'] },
    { roles: ['UNKNOWN'] },
    { warehouseIds: [] },
  ])(
    'denies mixed/legacy/unknown roles and unassigned scope %j',
    async (changed) => {
      iam.authenticate.mockResolvedValue({
        ...seller,
        actorScope: 'PLATFORM',
        tenantId: null,
        roles: ['WAREHOUSE_STAFF'],
        warehouseIds: [warehouseId],
        ...changed,
      });
      expect((await post(input)).status).toBe(403);
      expect(inspections.propose).not.toHaveBeenCalled();
    },
  );
  it('rejects malformed UUID paths and unauthenticated writes', async () => {
    staff();
    expect(
      (
        await fetch(`${url}${path.replace(`/asns/${id}/`, '/asns/bad/')}`, {
          headers,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${url}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input),
        })
      ).status,
    ).toBe(401);
    expect(inspections.propose).not.toHaveBeenCalled();
  });
});
