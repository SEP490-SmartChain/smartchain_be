import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_GUARD, APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { DispatchRepository, RedisCarrierBreaker } from '@orca/dispatch';
import { ShipmentLabelStorage, ApplicationError } from '@orca/shared';
import { TrackingService } from '@orca/tracking';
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
    requestCancel: jest.fn(),
  };
  const labels = { get: jest.fn(), put: jest.fn() };
  const tracking = { timeline: jest.fn() };
  const breaker = { read: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ShipmentsController, CarrierBreakersController],
      providers: [
        { provide: DispatchRepository, useValue: repository },
        { provide: ShipmentLabelStorage, useValue: labels },
        { provide: TrackingService, useValue: tracking },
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
    tracking.timeline.mockResolvedValue({
      items: [],
      pagination: { limit: 50, hasNext: false, nextCursor: null },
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
  it('serves a GHN HTML label as a sandboxed download, never inline', async () => {
    repository.detail.mockResolvedValue({
      view: { id, tenantId, labelAvailable: true },
      labelKey: `shipment-labels/${tenantId}/${id}.html`,
    });
    labels.get.mockResolvedValue(
      Buffer.from('<html><body>label</body></html>'),
    );

    const r = await get(`/v1/shipments/${id}/label`);

    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch('text/html');
    expect(r.headers.get('content-disposition')).toMatch(/attachment/);
    expect(r.headers.get('content-security-policy')).toMatch(/^sandbox/);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('cache-control')).toBe('private, no-store');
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
  const post = (path: string) =>
    fetch(url + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer test-only' },
    });
  it('requests waybill cancellation with the authenticated platform scope', async () => {
    repository.requestCancel.mockResolvedValue('REQUESTED');

    const r = await post(`/v1/shipments/${id}/cancel`);

    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({
      success: true,
      data: { result: 'REQUESTED' },
    });
    expect(repository.requestCancel).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'PLATFORM',
        action: 'shipment.update',
      }),
      id,
    );
  });
  it.each([
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ACCOUNTANT',
  ])(
    'denies waybill cancellation to %s before the repository',
    async (role) => {
      iam.authenticate.mockResolvedValue({
        ...actor,
        actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
        tenantId: role.startsWith('SELLER') ? tenantId : null,
        roles: [role],
      });

      expect((await post(`/v1/shipments/${id}/cancel`)).status).toBe(403);
      expect(repository.requestCancel).not.toHaveBeenCalled();
    },
  );
  it('maps a non-cancellable shipment to a 422 business error', async () => {
    repository.requestCancel.mockRejectedValueOnce(
      new ApplicationError({
        category: 'BUSINESS_RULE',
        code: 'DISPATCH.CANCELLATION_NOT_ALLOWED',
        message: 'Not cancellable.',
      }),
    );

    expect((await post(`/v1/shipments/${id}/cancel`)).status).toBe(422);
  });
  it('rejects a malformed shipment id before the repository', async () => {
    expect((await post('/v1/shipments/not-a-uuid/cancel')).status).toBe(400);
    expect(repository.requestCancel).not.toHaveBeenCalled();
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
  it('seller list receives authenticated own-tenant context and hides amounts for SELLER_STAFF', async () => {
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
    expect(repository.list.mock.calls[0]?.[2]).toEqual({
      includeAmounts: false,
    });
  });
  it('enables shipment amount projection for ORCA_ADMIN, OPS_DISPATCHER and SELLER_OWNER while hiding it for WAREHOUSE_MANAGER', async () => {
    expect((await get('/v1/shipments')).status).toBe(200);
    expect(repository.list.mock.calls[0]?.[2]).toEqual({
      includeAmounts: true,
    });

    repository.list.mockClear();
    iam.authenticate.mockResolvedValue({
      ...actor,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['OPS_DISPATCHER'],
      warehouseIds: [randomUUID()],
    });
    expect((await get('/v1/shipments')).status).toBe(200);
    expect(repository.list.mock.calls[0]?.[2]).toEqual({
      includeAmounts: true,
    });

    repository.list.mockClear();
    iam.authenticate.mockResolvedValue({
      ...actor,
      actorScope: 'TENANT',
      tenantId,
      roles: ['SELLER_OWNER'],
    });
    expect((await get('/v1/shipments')).status).toBe(200);
    expect(repository.list.mock.calls[0]?.[2]).toEqual({
      includeAmounts: true,
    });

    repository.list.mockClear();
    iam.authenticate.mockResolvedValue({
      ...actor,
      actorScope: 'PLATFORM',
      tenantId: null,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [randomUUID()],
    });
    expect((await get('/v1/shipments')).status).toBe(200);
    expect(repository.list.mock.calls[0]?.[2]).toEqual({
      includeAmounts: false,
    });
  });
  it('passes the authenticated scope to timeline and rejects invalid pagination', async () => {
    const result = await get(`/v1/shipments/${id}/timeline`);
    expect(result.status).toBe(200);
    expect(tracking.timeline).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'PLATFORM',
        action: 'shipment.read',
      }),
      id,
      expect.objectContaining({ limit: 50 }),
    );
    tracking.timeline.mockClear();
    expect((await get(`/v1/shipments/${id}/timeline?limit=101`)).status).toBe(
      400,
    );
    expect(
      (await get(`/v1/shipments/${id}/timeline?cursor=invalid`)).status,
    ).toBe(400);
    expect(tracking.timeline).not.toHaveBeenCalled();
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
