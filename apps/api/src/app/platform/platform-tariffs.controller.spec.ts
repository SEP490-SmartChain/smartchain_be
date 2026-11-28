import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_GUARD, APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import { RatingCatalogueService } from '@orca/catalog';
import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { TariffRepository } from '@orca/rating';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PlatformTariffsController } from './platform-tariffs.controller';

describe('Platform tariff HTTP contract', () => {
  let app: INestApplication, url: string;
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
  const tariffs = {
    listPurchase: jest.fn(),
    listSeller: jest.fn(),
    close: jest.fn(),
    read: jest.fn(),
    freightMarkup: jest.fn(),
    saveFreightMarkup: jest.fn(),
  };
  const catalogue = { services: jest.fn(), zoneCodes: jest.fn() };
  const carrierId = randomUUID();
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PlatformTariffsController],
      providers: [
        { provide: TariffRepository, useValue: tariffs },
        { provide: RatingCatalogueService, useValue: catalogue },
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
  afterAll(async () => app.close());
  beforeEach(() => {
    jest.clearAllMocks();
    iam.authenticate.mockResolvedValue(actor);
  });
  function request(path: string, body?: unknown, method?: string) {
    return fetch(`${url}/v1/platform/tariffs/${path}`, {
      method: method ?? (body ? 'POST' : 'GET'),
      headers: {
        authorization: 'Bearer fixture',
        'content-type': 'application/json',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'WAREHOUSE_STAFF',
    'OPS_DISPATCHER',
  ])('denies tariff access to %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...actor,
      roles: [role],
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: randomUUID(),
    });
    expect((await request('purchase')).status).toBe(403);
    expect(tariffs.listPurchase).not.toHaveBeenCalled();
  });
  it.each([
    ['purchase', {}],
    ['sell', {}],
    [`purchase/${randomUUID()}/publish`, { expectedVersion: 1 }],
    [`sell/${randomUUID()}/publish`, { expectedVersion: 1 }],
    ['preview', {}],
  ])(
    'returns 404 for the retired manual tariff route POST %s',
    async (path, body) => {
      expect((await request(path, body)).status).toBe(404);
      expect(tariffs.close).not.toHaveBeenCalled();
    },
  );
  it('rejects the retired API purchase card suggestion without running it', async () => {
    // The path now falls through to the generic read route, where the non-UUID id is refused.
    expect(
      (await request(`purchase/api-suggestion?serviceId=${randomUUID()}`))
        .status,
    ).toBe(400);
  });
  it('permits Accountant tariff reads with the standard pagination envelope', async () => {
    iam.authenticate.mockResolvedValue({
      ...actor,
      roles: ['ORCA_ACCOUNTANT'],
    });
    tariffs.listPurchase.mockResolvedValue({
      items: [{ id: 'tariff', status: 'DRAFT' }],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    const response = await request('purchase');
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      success: boolean;
      data: unknown;
      meta: { pagination: unknown };
    };
    expect(result).toMatchObject({
      success: true,
      data: [{ id: 'tariff', status: 'DRAFT' }],
      meta: { pagination: { limit: 20, hasNext: false, nextCursor: null } },
    });
    expect(tariffs.listPurchase.mock.calls[0]?.[0]).toMatchObject({
      platformUserId: actor.userId,
      actorScope: 'PLATFORM',
      action: 'carrier_purchase.read',
    });
  });
  it.each(['ORCA_ADMIN', 'ORCA_ACCOUNTANT'])(
    'returns only configured zone codes for tariff selection to %s',
    async (role) => {
      iam.authenticate.mockResolvedValue({ ...actor, roles: [role] });
      catalogue.zoneCodes.mockResolvedValue(['INTRA_PROVINCE']);
      const response = await request(`carriers/${carrierId}/zone-codes`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: ['INTRA_PROVINCE'] });
      expect(catalogue.zoneCodes).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'carrier.read',
          actorScope: 'PLATFORM',
        }),
        carrierId,
      );
    },
  );
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'WAREHOUSE_STAFF',
    'WAREHOUSE_MANAGER',
    'OPS_DISPATCHER',
  ])('denies tariff zone metadata to %s', async (role) => {
    iam.authenticate.mockResolvedValue({ ...actor, roles: [role] });
    expect((await request(`carriers/${carrierId}/zone-codes`)).status).toBe(
      403,
    );
    expect(catalogue.zoneCodes).not.toHaveBeenCalled();
  });
  it('rejects malformed carrier identity before reading zones', async () => {
    expect((await request('carriers/invalid/zone-codes')).status).toBe(400);
    expect(catalogue.zoneCodes).not.toHaveBeenCalled();
  });

  it('allows only ORCA_ADMIN to read and update freight markup with strict VND validation', async () => {
    tariffs.freightMarkup.mockResolvedValue({ markupVnd: '5000', version: 1 });
    const getRes = await request('freight-markup');
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toMatchObject({
      success: true,
      data: { markupVnd: '5000', version: 1 },
    });

    tariffs.saveFreightMarkup.mockResolvedValue({
      markupVnd: '7000',
      version: 2,
    });
    const putRes = await request(
      'freight-markup',
      { markupVnd: '7000', expectedVersion: 1 },
      'PUT',
    );
    expect(putRes.status).toBe(200);
    expect(await putRes.json()).toMatchObject({
      success: true,
      data: { markupVnd: '7000', version: 2 },
    });
    expect(tariffs.saveFreightMarkup).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'PLATFORM',
        action: 'tariff.update',
      }),
      1,
      '7000',
    );

    expect(
      (
        await request(
          'freight-markup',
          { markupVnd: '-100', expectedVersion: 1 },
          'PUT',
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          'freight-markup',
          { markupVnd: '7000', expectedVersion: 1, extra: true },
          'PUT',
        )
      ).status,
    ).toBe(400);
  });

  it.each([
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
  ])('denies freight markup read and write to %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...actor,
      roles: [role],
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? randomUUID() : null,
    });
    expect((await request('freight-markup')).status).toBe(403);
    expect(
      (
        await request(
          'freight-markup',
          { markupVnd: '7000', expectedVersion: 1 },
          'PUT',
        )
      ).status,
    ).toBe(403);
    expect(tariffs.freightMarkup).not.toHaveBeenCalled();
    expect(tariffs.saveFreightMarkup).not.toHaveBeenCalled();
  });
});
