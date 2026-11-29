import 'reflect-metadata';
import type { Server } from 'http';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import {
  OrderFreightPort,
  OriginScopePort,
  SellerQuotePort,
  type EstimateResult,
  type OrderFreightRow,
  type Origin,
} from '@orca/dispatch';
import {
  AuthGuard,
  IamService,
  OrcaActionGuard,
  type AuthPrincipal,
} from '@orca/iam';
import { ApplicationError } from '@orca/shared';

import { HttpExceptionFilter } from '../../common/http/http-exception.filter';
import { TransformInterceptor } from '../../common/http/transform.interceptor';
import { I18nMessageService } from '../../common/i18n/i18n-message.service';
import { SellerFreightController } from './seller-freight.controller';

const GOLDEN_FIXTURE = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      '../../../../../../packages/dispatch/src/lib/seller-freight/shared/estimate.examples.json',
    ),
    'utf8',
  ),
) as {
  originsPopulated: { items: Origin[] };
  estimateInputStandard: Record<string, unknown>;
  estimateResultAllQuoted: EstimateResult;
};

const SELLER_A_OWNER: AuthPrincipal = {
  userId: '00000200-0000-4000-8000-000000000001',
  tenantId: '00000100-0000-4000-8000-000000000001',
  sessionId: '00000999-0000-4000-8000-000000000001',
  actorScope: 'TENANT',
  email: 'owner-a@orca.test',
  fullName: 'Owner A',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
  warehouseIds: [],
  serviceStatus: 'ACTIVE',
};

const SELLER_A_STAFF: AuthPrincipal = {
  ...SELLER_A_OWNER,
  userId: '00000200-0000-4000-8000-000000000002',
  roles: ['SELLER_STAFF'],
};

const PLATFORM_DISPATCHER: AuthPrincipal = {
  ...SELLER_A_OWNER,
  userId: '00000300-0000-4000-8000-000000000002',
  tenantId: null,
  actorScope: 'PLATFORM',
  roles: ['OPS_DISPATCHER'],
};

const SUSPENDED_OWNER: AuthPrincipal = {
  ...SELLER_A_OWNER,
  serviceStatus: 'SUSPENDED',
};

async function createHttpHarness() {
  let activePrincipal: AuthPrincipal | null = SELLER_A_OWNER;

  const originScope: OriginScopePort = {
    list: jest.fn().mockResolvedValue(GOLDEN_FIXTURE.originsPopulated.items),
    require: jest.fn(),
  };
  const sellerQuote: SellerQuotePort = {
    estimate: jest
      .fn()
      .mockResolvedValue(GOLDEN_FIXTURE.estimateResultAllQuoted),
  };
  const orderFreight: OrderFreightPort = {
    status: jest.fn(async (_actor, ids: readonly string[]) =>
      ids.map(
        (orderId): OrderFreightRow => ({
          orderId,
          state: 'VISIBLE',
          orderVersion: 2,
          sourceRevision: 'rev-1',
          asOf: '2026-11-28T03:35:00.000Z',
          parcelCount: 1,
          recorded: { count: 1, subtotalVnd: '35000' },
          estimated: { count: 0, subtotalVnd: null },
          parcels: [
            {
              fulfillmentOrderId: '00001050-0000-4000-8000-000000000001',
              freight: {
                state: 'RECORDED',
                amountVnd: '35000',
                recordedAt: '2026-11-28T03:10:00.000Z',
              },
            },
          ],
        }),
      ),
    ),
    lookup: jest.fn(
      async (_actor, items): Promise<OrderFreightRow[]> =>
        items.map(
          (item): OrderFreightRow => ({
            orderId: item.orderId,
            state: 'NOT_FOUND',
          }),
        ),
    ),
  };
  const iamMock = {
    authenticate: jest.fn(async (token: string) => {
      if (token === 'staff') return SELLER_A_STAFF;
      if (token === 'platform') return PLATFORM_DISPATCHER;
      if (token === 'suspended') return SUSPENDED_OWNER;
      if (token === 'owner') return SELLER_A_OWNER;
      if (activePrincipal) return activePrincipal;
      throw new ApplicationError({
        category: 'AUTHENTICATION',
        code: 'AUTH.UNAUTHENTICATED',
        message: 'Invalid token',
      });
    }),
  };

  @Module({
    controllers: [SellerFreightController],
    providers: [
      OrcaActionGuard,
      { provide: IamService, useValue: iamMock },
      { provide: OriginScopePort, useValue: originScope },
      { provide: SellerQuotePort, useValue: sellerQuote },
      { provide: OrderFreightPort, useValue: orderFreight },
      {
        provide: I18nMessageService,
        useValue: {
          translate: (_key: string, fallback: string) => fallback,
          translateText: (text: string) => text,
        },
      },
      { provide: APP_GUARD, useClass: AuthGuard },
      { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      { provide: APP_FILTER, useClass: HttpExceptionFilter },
    ],
  })
  class TestApiModule {}

  const moduleRef = await Test.createTestingModule({
    imports: [TestApiModule],
  }).compile();

  const app: INestApplication = moduleRef.createNestApplication();
  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();
  await app.listen(0, '127.0.0.1');
  const server = app.getHttpServer() as Server;
  const address = server.address();
  const baseUrl =
    typeof address === 'object' && address
      ? `http://127.0.0.1:${address.port}/api/v1/seller/freight-estimates`
      : '';

  return {
    app,
    baseUrl,
    originScope,
    sellerQuote,
    orderFreight,
    setPrincipal: (principal: AuthPrincipal | null) => {
      activePrincipal = principal;
    },
  };
}

describe('SellerFreightController (C04 HTTP & RBAC contract)', () => {
  let h: Awaited<ReturnType<typeof createHttpHarness>>;

  beforeEach(async () => {
    h = await createHttpHarness();
  });

  afterEach(async () => {
    await h.app.close();
  });

  it.each(['order-status', 'order-lookup'] as const)(
    'D11 validates %s opt-in and applies the Owner guard before reading prices',
    async (path) => {
      const orderId = '00001030-0000-4000-8000-000000000001';
      const status = path === 'order-status';
      const body = status ? { orderIds: [orderId] } : { items: [{ orderId }] };
      const read = status ? h.orderFreight.status : h.orderFreight.lookup;
      const post = (role: string, extra: Record<string, unknown>) =>
        fetch(h.baseUrl + '/' + path, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + role,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ...body, ...extra }),
        });
      expect(
        (await post('staff', { includeDispatchReview: true })).status,
      ).toBe(403);
      expect(
        (await post('owner', { includeDispatchReview: 'true' })).status,
      ).toBe(400);
      expect(read).not.toHaveBeenCalled();
      expect((await post('owner', {})).status).toBe(200);
      expect(read).toHaveBeenLastCalledWith(
        expect.objectContaining({ tenantId: SELLER_A_OWNER.tenantId }),
        status ? body.orderIds : body.items,
        undefined,
      );
      expect(
        (await post('owner', { includeDispatchReview: true })).status,
      ).toBe(200);
      expect(read).toHaveBeenLastCalledWith(
        expect.objectContaining({ tenantId: SELLER_A_OWNER.tenantId }),
        status ? body.orderIds : body.items,
        true,
      );
    },
  );

  it('serves GET origins and POST estimate matching golden wire JSON with Cache-Control: no-store', async () => {
    const originsRes = await fetch(`${h.baseUrl}/origins`, {
      headers: { Authorization: 'Bearer owner' },
    });
    expect(originsRes.status).toBe(200);
    expect(originsRes.headers.get('cache-control')).toBe('no-store');
    const originsBody = (await originsRes.json()) as {
      success: boolean;
      data: unknown;
    };
    expect(originsBody.success).toBe(true);
    expect(originsBody.data).toEqual(GOLDEN_FIXTURE.originsPopulated);

    const estRes = await fetch(h.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(GOLDEN_FIXTURE.estimateInputStandard),
    });
    expect(estRes.status).toBe(200);
    expect(estRes.headers.get('cache-control')).toBe('no-store');
    const estBody = (await estRes.json()) as {
      success: boolean;
      data: EstimateResult;
    };
    expect(estBody.success).toBe(true);
    expect(estBody.data).toEqual(GOLDEN_FIXTURE.estimateResultAllQuoted);
  });

  it('enforces 401 unauthenticated, 403 for STAFF/PLATFORM, and SUSPENDED denial on estimate vs read-only access on order-status', async () => {
    const noAuth = await fetch(`${h.baseUrl}/origins`);
    expect(noAuth.status).toBe(401);

    const staffRes = await fetch(`${h.baseUrl}/origins`, {
      headers: { Authorization: 'Bearer staff' },
    });
    expect(staffRes.status).toBe(403);

    const staffOrderRes = await fetch(`${h.baseUrl}/order-status`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer staff',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        orderIds: ['00001030-0000-4000-8000-000000000001'],
      }),
    });
    expect(staffOrderRes.status).toBe(403);

    const platformRes = await fetch(`${h.baseUrl}/origins`, {
      headers: { Authorization: 'Bearer platform' },
    });
    expect(platformRes.status).toBe(403);

    const suspendedEstimate = await fetch(h.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer suspended',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(GOLDEN_FIXTURE.estimateInputStandard),
    });
    expect(suspendedEstimate.status).toBe(403);

    const suspendedOrderStatus = await fetch(`${h.baseUrl}/order-status`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer suspended',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        orderIds: ['00001030-0000-4000-8000-000000000001'],
      }),
    });
    expect(suspendedOrderStatus.status).toBe(200);
  });

  it('rejects extra PII/fee fields, >12-digit VND, and duplicate orderIds with HTTP 400', async () => {
    const piiRes = await fetch(h.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...GOLDEN_FIXTURE.estimateInputStandard,
        recipientPhone: '0900000001',
      }),
    });
    expect(piiRes.status).toBe(400);

    const bigMoneyRes = await fetch(h.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...GOLDEN_FIXTURE.estimateInputStandard,
        codVnd: '1000000000000',
      }),
    });
    expect(bigMoneyRes.status).toBe(400);

    const dupStatus = await fetch(`${h.baseUrl}/order-status`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        orderIds: [
          '00001030-0000-4000-8000-000000000001',
          '00001030-0000-4000-8000-000000000001',
        ],
      }),
    });
    expect(dupStatus.status).toBe(400);
  });

  it('maps NOT_FOUND -> 404, RATE_LIMIT -> 429 with Retry-After, and DEPENDENCY_UNAVAILABLE -> 503', async () => {
    jest.mocked(h.sellerQuote.estimate).mockRejectedValueOnce(
      new ApplicationError({
        category: 'NOT_FOUND',
        code: 'FREIGHT_ESTIMATE.ORIGIN_NOT_FOUND',
        message: 'Warehouse unavailable',
      }),
    );
    const notFound = await fetch(h.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(GOLDEN_FIXTURE.estimateInputStandard),
    });
    expect(notFound.status).toBe(404);

    jest.mocked(h.sellerQuote.estimate).mockRejectedValueOnce(
      new ApplicationError({
        category: 'RATE_LIMIT',
        code: 'FREIGHT_ESTIMATE.RATE_LIMITED',
        message: 'Too many requests',
        details: { retryAfter: 12 },
        retryable: true,
      }),
    );
    const rateLimited = await fetch(h.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(GOLDEN_FIXTURE.estimateInputStandard),
    });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.headers.get('retry-after')).toBe('12');

    jest.mocked(h.sellerQuote.estimate).mockRejectedValueOnce(
      new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'FREIGHT_ESTIMATE.TEMPORARILY_UNAVAILABLE',
        message: 'Upstream carrier timeout',
        retryable: true,
      }),
    );
    const unavailable = await fetch(h.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(GOLDEN_FIXTURE.estimateInputStandard),
    });
    expect(unavailable.status).toBe(503);
  });
});
