import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_GUARD, APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import { RatingCatalogueService } from '@orca/catalog';
import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { RateProposalService } from '@orca/platform';
import { RatingService, TariffRepository } from '@orca/rating';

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
    writePurchase: jest.fn(),
    writeSeller: jest.fn(),
    publishPurchase: jest.fn(),
    publishSeller: jest.fn(),
    close: jest.fn(),
    read: jest.fn(),
  };
  const rating = { preview: jest.fn() };
  const catalogue = { services: jest.fn(), zoneCodes: jest.fn() };
  const proposals = { purchaseCardSuggestion: jest.fn() };
  const policy = {
    version: 1,
    divisor: 5000,
    roundingGram: 500,
    returnFeeVnd: '10000',
    declaredValuePpm: 0,
  };
  const input = {
    carrierId: randomUUID(),
    serviceId: randomUUID(),
    zone: 'Z1',
    effectiveFrom: '2026-10-12T00:00:00.000Z',
    effectiveTo: null,
    policy,
    bands: [
      {
        minWeightG: 0,
        maxWeightG: null,
        includedWeightG: 1000,
        stepWeightG: 500,
        basePriceVnd: '19000',
        stepPriceVnd: '5000',
      },
    ],
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PlatformTariffsController],
      providers: [
        { provide: TariffRepository, useValue: tariffs },
        { provide: RatingService, useValue: rating },
        { provide: RatingCatalogueService, useValue: catalogue },
        { provide: RateProposalService, useValue: proposals },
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
  function request(path: string, body?: unknown) {
    return fetch(`${url}/v1/platform/tariffs/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer fixture',
        'content-type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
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
    expect((await request('purchase', input)).status).toBe(403);
    expect(tariffs.writePurchase).not.toHaveBeenCalled();
  });
  it('suggests purchase card bands from API prices for a valid service and zone', async () => {
    const serviceId = randomUUID();
    proposals.purchaseCardSuggestion.mockResolvedValue({ bands: [] });
    const response = await request(
      `purchase/api-suggestion?serviceId=${serviceId}&zone=NOI_TINH`,
    );
    expect(response.status).toBe(200);
    expect(proposals.purchaseCardSuggestion).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'carrier_purchase.read' }),
      serviceId,
      'NOI_TINH',
    );
  });
  it('rejects a purchase card suggestion with an invalid zone', async () => {
    const response = await request(
      `purchase/api-suggestion?serviceId=${randomUUID()}&zone=bad zone`,
    );
    expect(response.status).toBe(400);
    expect(proposals.purchaseCardSuggestion).not.toHaveBeenCalled();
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
      const response = await request(`carriers/${input.carrierId}/zone-codes`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: ['INTRA_PROVINCE'] });
      expect(catalogue.zoneCodes).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'carrier.read',
          actorScope: 'PLATFORM',
        }),
        input.carrierId,
      );
      expect(tariffs.writePurchase).not.toHaveBeenCalled();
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
    expect(
      (await request(`carriers/${input.carrierId}/zone-codes`)).status,
    ).toBe(403);
    expect(catalogue.zoneCodes).not.toHaveBeenCalled();
  });
  it('rejects malformed carrier identity before reading zones', async () => {
    expect((await request('carriers/invalid/zone-codes')).status).toBe(400);
    expect(catalogue.zoneCodes).not.toHaveBeenCalled();
  });
  it('rejects client tenant impersonation and invalid nested policy before writing', async () => {
    expect(
      (await request('purchase', { ...input, tenantId: randomUUID() })).status,
    ).toBe(400);
    expect(
      (
        await request('purchase', {
          ...input,
          policy: { ...policy, divisor: 0 },
        })
      ).status,
    ).toBe(400);
    expect(tariffs.writePurchase).not.toHaveBeenCalled();
  });
  it('uses server-owned context and never posts charges in preview', async () => {
    rating.preview.mockResolvedValue({
      version: 1,
      preview: true,
      complete: false,
      parcels: [],
      sellerTotalVnd: null,
    });
    const response = await request('preview', {
      sellerTariffId: randomUUID(),
      parcels: [
        {
          packageId: randomUUID(),
          warehouseId: randomUUID(),
          destinationProvince: '79',
          weightGram: 1000,
          lengthCm: '10',
          widthCm: '10',
          heightCm: '10',
        },
      ],
    });
    expect(response.status).toBe(200);
    expect(rating.preview.mock.calls[0]?.[0]).toMatchObject({
      platformUserId: actor.userId,
      actorScope: 'PLATFORM',
    });
    expect(tariffs.writePurchase).not.toHaveBeenCalled();
    expect(tariffs.writeSeller).not.toHaveBeenCalled();
  });
  it('does not widen warehouse grants for Accountant preview', async () => {
    iam.authenticate.mockResolvedValue({
      ...actor,
      roles: ['ORCA_ACCOUNTANT'],
    });
    expect((await request('preview', {})).status).toBe(403);
    expect(rating.preview).not.toHaveBeenCalled();
  });
});
