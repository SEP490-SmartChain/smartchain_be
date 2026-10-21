import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import { ServiceTariffService } from '@orca/billing';
import {
  AuthGuard,
  IamService,
  type AuthPrincipal,
  type AuthRole,
} from '@orca/iam';

import { ServiceTariffsController } from './service-tariffs.controller';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';

const id = '00000000-0000-4000-8000-000000000001';
function actor(role: AuthRole): AuthPrincipal {
  return {
    userId: id,
    sessionId: id,
    actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
    tenantId: role.startsWith('SELLER') ? id : null,
    roles: [role],
    permissions: [],
    email: 'synthetic@example.test',
    fullName: 'Synthetic',
    phone: null,
    avatarUrl: null,
  };
}
describe('SS-999 service tariff API', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const tariffs = {
    list: jest.fn(),
    write: jest.fn(),
    publish: jest.fn(),
    close: jest.fn(),
  };
  const headers = {
    authorization: 'Bearer synthetic-token',
    'content-type': 'application/json',
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ServiceTariffsController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: ServiceTariffService, useValue: tariffs },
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
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/commercial/service-tariffs`;
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(actor('ORCA_ADMIN'));
    tariffs.list.mockResolvedValue({
      items: [],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
  });
  it('requires authentication', async () => {
    expect((await fetch(url)).status).toBe(401);
    expect(tariffs.list).not.toHaveBeenCalled();
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'WAREHOUSE_STAFF',
    'WAREHOUSE_MANAGER',
    'OPS_DISPATCHER',
  ] as AuthRole[])('rejects financial configuration for %s', async (role) => {
    iam.authenticate.mockResolvedValue(actor(role));
    expect((await fetch(url, { headers })).status).toBe(403);
    expect(tariffs.list).not.toHaveBeenCalled();
  });
  it.each(['ORCA_ADMIN', 'ORCA_ACCOUNTANT'] as AuthRole[])(
    'returns cursor metadata in the standard envelope for %s',
    async (role) => {
      iam.authenticate.mockResolvedValue(actor(role));
      const response = await fetch(url, { headers });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        success: true,
        data: [],
        meta: { pagination: { limit: 20, hasNext: false, nextCursor: null } },
      });
    },
  );
  it('rejects tenant impersonation and invalid money at validation before persistence', async () => {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        code: 'DEMO',
        versionNo: 1,
        effectiveFrom: '2026-11-01T00:00:00Z',
        effectiveTo: null,
        tenantId: id,
        reason: 'Synthetic',
        lines: [
          {
            feeType: 'INBOUND_CARTON',
            unit: 'CARTON',
            lowerBound: '0',
            upperBound: null,
            unitPriceVnd: 20000,
            rounding: 'CEIL_VND',
          },
        ],
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { statusCode: 400 },
    });
    expect(tariffs.write).not.toHaveBeenCalled();
  });
});
