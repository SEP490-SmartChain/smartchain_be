import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_GUARD, APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import { DispatchRepository, RedisCarrierBreaker } from '@smartchain/dispatch';
import { ShipmentLabelStorage, ApplicationError } from '@smartchain/shared';
import { ShipmentsController } from './shipments.controller';
import { CarrierBreakersController } from './carrier-breakers.controller';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
describe('Shipment HTTP authorization and binary contract', () => {
  let app: INestApplication, url: string;
  const id = randomUUID(),
    tenantId = randomUUID();
  const actor: AuthPrincipal = {
    userId: randomUUID(),
    sessionId: randomUUID(),
    tenantId: null,
    actorScope: 'PLATFORM',
    roles: ['ORCA_ADMIN'],
    permissions: [],
    email: 'test@orca.test',
    fullName: 'Test',
    phone: null,
    avatarUrl: null,
  };
  const iam = { authenticate: jest.fn() };
  const repository = {
    list: jest.fn(),
    detail: jest.fn(),
    breakerDirectory: jest.fn(),
  };
  const labels = { get: jest.fn(), put: jest.fn() };
  const breaker = { read: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ShipmentsController, CarrierBreakersController],
      providers: [
        { provide: DispatchRepository, useValue: repository },
        { provide: ShipmentLabelStorage, useValue: labels },
        { provide: RedisCarrierBreaker, useValue: breaker },
        { provide: IamService, useValue: iam },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
        I18nMessageService,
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
    url = await app.getUrl();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    iam.authenticate.mockResolvedValue(actor);
    repository.detail.mockResolvedValue({
      view: { id, tenantId, labelAvailable: true },
      labelKey: `shipment-labels/${tenantId}/${id}.pdf`,
    });
    labels.get.mockResolvedValue(Buffer.from('%PDF-test'));
    repository.list.mockResolvedValue({
      items: [],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
  });
  const get = (path: string) =>
    fetch(url + path, { headers: { Authorization: 'Bearer test-only' } });
  it('returns private binary PDF without JSON envelope', async () => {
    const r = await get(`/v1/shipments/${id}/label`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch('application/pdf');
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(await r.text()).toBe('%PDF-test');
  });
  it.each([
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ACCOUNTANT',
  ])('denies label PDF to %s before storage access', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...actor,
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? tenantId : null,
      roles: [role],
    });
    expect((await get(`/v1/shipments/${id}/label`)).status).toBe(403);
    expect(labels.get).not.toHaveBeenCalled();
  });
  it('rejects cross-owner storage key despite metadata access', async () => {
    repository.detail.mockResolvedValue({
      view: { id, tenantId },
      labelKey: `shipment-labels/${randomUUID()}/${id}.pdf`,
    });
    expect((await get(`/v1/shipments/${id}/label`)).status).toBe(409);
    expect(labels.get).not.toHaveBeenCalled();
  });
  it('pending label returns conflict without calling storage', async () => {
    repository.detail.mockResolvedValue({
      view: { id, tenantId },
      labelKey: null,
    });
    expect((await get(`/v1/shipments/${id}/label`)).status).toBe(409);
    expect(labels.get).not.toHaveBeenCalled();
  });
  it('missing scoped shipment returns 404', async () => {
    repository.detail.mockRejectedValueOnce(
      new ApplicationError({
        category: 'NOT_FOUND',
        code: 'DISPATCH.SHIPMENT_NOT_FOUND',
        message: 'Shipment unavailable.',
      }),
    );
    expect((await get(`/v1/shipments/${id}`)).status).toBe(404);
  });
  it('validates cursor, UUID and page bounds before repository', async () => {
    for (const path of [
      '/v1/shipments?limit=51',
      '/v1/shipments?cursor=invalid',
      '/v1/shipments?tenantId=' + tenantId,
      '/v1/shipments/invalid',
    ])
      expect((await get(path)).status).toBe(400);
    expect(repository.list).not.toHaveBeenCalled();
  });
  it('seller list receives authenticated own-tenant context', async () => {
    iam.authenticate.mockResolvedValue({
      ...actor,
      actorScope: 'TENANT',
      tenantId,
      roles: ['SELLER_STAFF'],
    });
    expect((await get('/v1/shipments')).status).toBe(200);
    expect(repository.list.mock.calls[0]?.[0]).toMatchObject({
      actorScope: 'TENANT',
      tenantId,
      action: 'shipment.read',
    });
  });
  it('unavailable Redis is explicit and does not pretend healthy', async () => {
    repository.breakerDirectory.mockResolvedValue([
      {
        account_id: id,
        carrier_id: id,
        warehouse_id: id,
        environment: 'SANDBOX',
        status: 'CONNECTED',
      },
    ]);
    breaker.read.mockRejectedValue(new Error('test Redis fault'));
    const r = await get('/v1/platform/integrations/carrier-breakers');
    expect(r.status).toBe(200);
    expect(((await r.json()) as { data: unknown[] }).data[0]).toMatchObject({
      available: false,
      state: null,
      failures: null,
      openUntil: null,
    });
  });
});
