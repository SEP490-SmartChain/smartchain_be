import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { ReceiptEvidenceService } from '@orca/inventory';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ReceiptSessionEvidenceController } from './receipt-session-evidence.controller';
import { ReceiptEvidenceController } from './receipt-evidence.controller';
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
describe('UC-39 photo HTTP validation and role contract', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const photos = {
    list: jest.fn(),
    presign: jest.fn(),
    confirm: jest.fn(),
    download: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        ReceiptEvidenceController,
        ReceiptSessionEvidenceController,
      ],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: ReceiptEvidenceService, useValue: photos },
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
    photos.list.mockResolvedValue({ items: [] });
    photos.presign.mockResolvedValue({ evidence: { id }, upload: null });
    photos.confirm.mockResolvedValue({ id });
    photos.download.mockResolvedValue({ id });
  });

  const path = `/warehouses/${warehouseId}/asns/${id}/receiving/records/${id}/evidence`;
  const input = {
    operationKey: id,
    contentType: 'image/png',
    fileSizeBytes: 68,
    sha256: 'a'.repeat(64),
  };
  const post = (suffix: string, body: unknown) =>
    fetch(`${url}${path}${suffix}`, {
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
  it('starts a receipt video upload without a fabricated record ID', async () => {
    staff();
    const media = {
      ...input,
      expectedRound: 1,
      contentType: 'video/mp4',
      fileSizeBytes: 6 * 1024 * 1024,
    };
    const response = await fetch(
      `${url}/warehouses/${warehouseId}/asns/${id}/receiving/evidence/presign`,
      { method: 'POST', headers, body: JSON.stringify(media) },
    );
    expect(response.status).toBe(200);
    expect(photos.presign).toHaveBeenCalledWith(id, null, media, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'asn_evidence.create',
    });
  });
  it('rejects receipt media without the current receiving round', async () => {
    staff();
    const response = await fetch(
      `${url}/warehouses/${warehouseId}/asns/${id}/receiving/evidence/presign`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...input, contentType: 'video/mp4' }),
      },
    );
    expect(response.status).toBe(400);
    expect(photos.presign).not.toHaveBeenCalled();
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
  ])('denies %s uploading receipt-session media', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? id : null,
      roles: [role],
      warehouseIds: [warehouseId],
    });
    const response = await fetch(
      `${url}/warehouses/${warehouseId}/asns/${id}/receiving/evidence/presign`,
      { method: 'POST', headers, body: JSON.stringify(input) },
    );
    expect(response.status).toBe(403);
    expect(photos.presign).not.toHaveBeenCalled();
  });
  it('derives Staff identity, action and warehouse from authentication and the path', async () => {
    staff();
    const response = await post('/presign', input);
    expect(response.status).toBe(200);
    expect(photos.presign).toHaveBeenCalledWith(id, id, input, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'asn_evidence.create',
    });
  });
  it.each([
    { operationKey: 'bad' },
    { sha256: 'a'.repeat(63) },
    { sha256: 'A'.repeat(64) },
    { contentType: 'image/svg+xml' },
    { fileSizeBytes: 0 },
    { fileSizeBytes: 11 },
    { fileSizeBytes: 5242881 },
    { fileSizeBytes: 68.5 },
    { fileSizeBytes: '68' },
    { objectKey: 'tenants/another/photo.png' },
    { tenantId: id },
    { uploadedByPlatformUserId: id },
    { verifiedAt: '2026-10-12T00:00:00Z' },
  ])('rejects invalid or forged photo input %j', async (changed) => {
    staff();
    expect((await post('/presign', { ...input, ...changed })).status).toBe(400);
    expect(photos.presign).not.toHaveBeenCalled();
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
  ])('denies %s creating receipt photos', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? id : null,
      roles: [role],
      warehouseIds: [warehouseId],
    });
    expect((await post('/presign', input)).status).toBe(403);
    expect(photos.presign).not.toHaveBeenCalled();
  });
  it('allows Manager read and denies Manager confirmation', async () => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [warehouseId],
    });
    expect((await fetch(`${url}${path}`, { headers })).status).toBe(200);
    expect(
      (await fetch(`${url}${path}/${id}/download`, { headers })).status,
    ).toBe(200);
    expect((await post(`/${id}/confirm`, {})).status).toBe(403);
    expect(photos.confirm).not.toHaveBeenCalled();
  });
  it('denies missing assignment, mixed principal and unknown role', async () => {
    for (const changed of [
      { warehouseIds: [] },
      { tenantId: id },
      { roles: ['WAREHOUSE_STAFF', 'SELLER_OWNER'] },
      { roles: ['WAREHOUSE_ADMIN'] },
    ]) {
      iam.authenticate.mockResolvedValue({
        ...seller,
        actorScope: 'PLATFORM',
        tenantId: null,
        roles: ['WAREHOUSE_STAFF'],
        warehouseIds: [warehouseId],
        ...changed,
      });
      expect((await post('/presign', input)).status).toBe(403);
    }
    expect(photos.presign).not.toHaveBeenCalled();
  });
  it('requires authentication for photo reads and writes', async () => {
    expect((await fetch(`${url}${path}`)).status).toBe(401);
    expect(
      (
        await fetch(`${url}${path}/presign`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input),
        })
      ).status,
    ).toBe(401);
  });
});
