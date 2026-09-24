import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import {
  InventoryReservationService,
  type ActiveReservation,
  type ReleaseReservationsResult,
} from '@smartchain/inventory';
import { ApplicationError } from '@smartchain/shared';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { InventoryReservationsController } from './inventory-reservations.controller';

const admin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  phone: null,
  avatarUrl: null,
  roles: ['TENANT_ADMIN'],
  permissions: [],
};
const fulfillmentOrderId = '00000000-0000-4000-8000-000000000040';
const reservation: ActiveReservation = {
  id: '00000000-0000-4000-8000-000000000050',
  fulfillmentOrderId,
  parentOrderCode: 'DH1234',
  fulfillmentSequenceNo: 1,
  productId: '00000000-0000-4000-8000-000000000010',
  sku: 'SKU-001',
  productName: 'Sample Product',
  warehouseId: '00000000-0000-4000-8000-000000000030',
  warehouseCode: 'HN-01',
  warehouseName: 'Ha Noi Hub',
  qty: 2,
  createdAt: new Date('2026-09-24T02:00:00.000Z'),
  expiresAt: new Date('2026-09-24T02:30:00.000Z'),
  ttlRemainingSeconds: 1500,
};
const releaseResult: ReleaseReservationsResult = {
  fulfillmentOrderId,
  releasedReservations: [
    {
      reservationId: reservation.id,
      productId: reservation.productId,
      warehouseId: reservation.warehouseId,
      qty: 2,
      onHandQtyAfter: 10,
      reservedQtyAfter: 0,
      availableQtyAfter: 10,
    },
  ],
};
const releasePath = `/v1/inventory/fulfillment-orders/${fulfillmentOrderId}/reservations/release`;

describe('InventoryReservationsController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const reservations = {
    listActiveReservations: jest.fn(),
    getReservationSummary: jest.fn(),
    releaseFulfillmentOrderReservations: jest.fn(),
  };
  const authorization = { authorization: 'Bearer access-token' };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InventoryReservationsController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: InventoryReservationService, useValue: reservations },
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
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api`;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(admin);
    reservations.listActiveReservations.mockResolvedValue({
      items: [reservation],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    reservations.getReservationSummary.mockResolvedValue({
      activeReservations: 4,
    });
    reservations.releaseFulfillmentOrderReservations.mockResolvedValue(
      releaseResult,
    );
  });

  function request(
    method: 'GET' | 'POST',
    path: string,
    headers: Record<string, string> = authorization,
  ): Promise<Response> {
    return fetch(`${baseUrl}${path}`, { method, headers });
  }

  describe('GET /v1/inventory/reservations', () => {
    it('returns tenant-scoped active reservations with pagination in meta', async () => {
      const response = await request(
        'GET',
        `/v1/inventory/reservations?limit=20&fulfillmentOrderId=${fulfillmentOrderId}`,
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: [
          {
            id: reservation.id,
            parentOrderCode: 'DH1234',
            fulfillmentSequenceNo: 1,
            sku: 'SKU-001',
            qty: 2,
            expiresAt: '2026-09-24T02:30:00.000Z',
            ttlRemainingSeconds: 1500,
          },
        ],
        meta: {
          pagination: { limit: 20, hasNext: false, nextCursor: null },
        },
      });
      expect(reservations.listActiveReservations).toHaveBeenCalledWith(
        admin.tenantId,
        expect.objectContaining({ limit: 20, fulfillmentOrderId }),
      );
    });

    it('applies the default limit', async () => {
      const response = await request('GET', '/v1/inventory/reservations');

      expect(response.status).toBe(200);
      expect(reservations.listActiveReservations).toHaveBeenCalledWith(
        admin.tenantId,
        expect.objectContaining({ limit: 20 }),
      );
    });

    it.each([
      ['cursor is not a UUID', 'cursor=not-a-uuid'],
      ['fulfillmentOrderId is not a UUID', 'fulfillmentOrderId=order-1'],
      ['limit is zero', 'limit=0'],
      ['limit exceeds 100', 'limit=101'],
      ['limit is not a number', 'limit=abc'],
      ['an unknown query parameter is sent', 'tenantId=other-tenant'],
    ])('rejects with 400 when %s', async (_case, query) => {
      const response = await request(
        'GET',
        `/v1/inventory/reservations?${query}`,
      );
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'VALIDATION.INVALID_REQUEST', statusCode: 400 },
      });
      expect(reservations.listActiveReservations).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/inventory/reservations/summary', () => {
    it('returns the active reservation count in the success envelope', async () => {
      const response = await request(
        'GET',
        '/v1/inventory/reservations/summary',
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: { activeReservations: 4 },
      });
      expect(reservations.getReservationSummary).toHaveBeenCalledWith(
        admin.tenantId,
      );
    });
  });

  describe('POST /v1/inventory/fulfillment-orders/:id/reservations/release', () => {
    it('releases with tenant and actor taken from the principal', async () => {
      const response = await request('POST', releasePath);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: {
          fulfillmentOrderId,
          releasedReservations: [
            { reservationId: reservation.id, qty: 2, availableQtyAfter: 10 },
          ],
        },
      });
      expect(
        reservations.releaseFulfillmentOrderReservations,
      ).toHaveBeenCalledWith({
        tenantId: admin.tenantId,
        fulfillmentOrderId,
        actorUserId: admin.userId,
      });
    });

    it('rejects with 400 when the fulfillment order id is not a UUID', async () => {
      const response = await request(
        'POST',
        '/v1/inventory/fulfillment-orders/order-1/reservations/release',
      );
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'VALIDATION.INVALID_REQUEST', statusCode: 400 },
      });
      expect(
        reservations.releaseFulfillmentOrderReservations,
      ).not.toHaveBeenCalled();
    });

    it.each([
      [
        'NOT_FOUND',
        'INVENTORY.RESERVATION_NOT_FOUND',
        404,
        'inventory.reservationNotFound',
      ],
      [
        'CONFLICT',
        'INVENTORY.RESERVATION_NOT_ACTIVE',
        409,
        'inventory.reservationNotActive',
      ],
    ] as const)(
      'maps %s errors to the error envelope with %s',
      async (category, code, status, messageKey) => {
        reservations.releaseFulfillmentOrderReservations.mockRejectedValue(
          new ApplicationError({
            category,
            code,
            message: 'Release failed.',
            messageKey,
          }),
        );

        const response = await request('POST', releasePath);
        const body = await response.json();

        expect(response.status).toBe(status);
        expect(body).toMatchObject({
          success: false,
          error: { code, statusCode: status },
        });
      },
    );
  });

  describe.each([
    ['GET', '/v1/inventory/reservations', 'listActiveReservations'],
    ['GET', '/v1/inventory/reservations/summary', 'getReservationSummary'],
    ['POST', releasePath, 'releaseFulfillmentOrderReservations'],
  ] as const)('authorization of %s %s', (method, path, handler) => {
    it('rejects requests without a Bearer token with 401', async () => {
      const response = await request(method, path, {});
      const body = await response.json();

      expect(response.status).toBe(401);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.UNAUTHENTICATED', statusCode: 401 },
      });
      expect(reservations[handler]).not.toHaveBeenCalled();
    });

    it('rejects the Accountant role with 403', async () => {
      iam.authenticate.mockResolvedValue({ ...admin, roles: ['ACCOUNTANT'] });

      const response = await request(method, path);
      const body = await response.json();

      expect(response.status).toBe(403);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
      });
      expect(reservations[handler]).not.toHaveBeenCalled();
    });

    it('rejects a principal without a tenant workspace with 403', async () => {
      iam.authenticate.mockResolvedValue({ ...admin, tenantId: null });

      const response = await request(method, path);
      const body = await response.json();

      expect(response.status).toBe(403);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
      });
      expect(reservations[handler]).not.toHaveBeenCalled();
    });

    it('allows the Dispatcher role', async () => {
      iam.authenticate.mockResolvedValue({ ...admin, roles: ['DISPATCHER'] });

      const response = await request(method, path);

      expect(response.status).toBe(200);
      expect(reservations[handler]).toHaveBeenCalledTimes(1);
    });
  });

  it('publishes the three contracts in OpenAPI', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('SmartChain').build(),
    );
    const list = document.paths['/api/v1/inventory/reservations']?.get;
    const summary =
      document.paths['/api/v1/inventory/reservations/summary']?.get;
    const release =
      document.paths[
        '/api/v1/inventory/fulfillment-orders/{fulfillmentOrderId}/reservations/release'
      ]?.post;
    const names = (parameters: readonly unknown[] | undefined): string[] =>
      (parameters ?? []).map(
        (parameter) => (parameter as { name: string }).name,
      );

    expect(Object.keys(list?.responses ?? {}).sort()).toEqual([
      '200',
      '400',
      '401',
      '403',
    ]);
    expect(names(list?.parameters).sort()).toEqual([
      'cursor',
      'fulfillmentOrderId',
      'limit',
    ]);
    expect(Object.keys(summary?.responses ?? {}).sort()).toEqual([
      '200',
      '401',
      '403',
    ]);
    expect(names(summary?.parameters)).toEqual([]);
    expect(Object.keys(release?.responses ?? {}).sort()).toEqual([
      '200',
      '400',
      '401',
      '403',
      '404',
      '409',
    ]);
    expect(names(release?.parameters)).toEqual(['fulfillmentOrderId']);
  });
});
