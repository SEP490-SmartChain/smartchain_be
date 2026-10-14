import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '@smartchain/db';
import { ApiKeyAuthService, AuthGuard, IamService } from '@smartchain/iam';
import {
  BillingFacade,
  OrdersModule,
  OrdersService,
  ChannelOrderEntryService,
} from '@smartchain/orders';
import { ApplicationError } from '@smartchain/shared';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { OrderIngestController } from './order-ingest.controller';

const tenantId = randomUUID();
const apiKeyId = randomUUID();
const productId = randomUUID();
const principal = { tenantId, apiKeyId, scopes: ['orders:write'] };
const rawKey = `orca_0123456789abcdef_${'A'.repeat(43)}`;
const input = {
  externalOrderCode: 'HTTP-TEST',
  sourceChannel: 'ERP',
  recipientName: 'Test receiver',
  recipientPhone: '0900000000',
  recipientAddress: 'Test address',
  toProvinceCode: '79',
  toWardCode: '001',
  codAmount: '100000',
  declaredValue: '100000',
  customerShippingFee: '0',
  shippingFeePayer: 'SENDER',
  items: [{ productId, qty: 1, unitPrice: '100000' }],
};

describe('Order ingest HTTP contract', () => {
  let app: INestApplication;
  let base: string;
  const auth = { authenticate: jest.fn() };
  const orders = { ingest: jest.fn() };
  const entry = { create: jest.fn(), options: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [OrderIngestController],
      providers: [
        { provide: IamService, useValue: { authenticate: jest.fn() } },
        { provide: ApiKeyAuthService, useValue: auth },
        { provide: OrdersService, useValue: orders },
        {
          provide: ChannelOrderEntryService,
          useValue: entry,
        },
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
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/ingest/orders`;
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    auth.authenticate.mockResolvedValue(principal);
    orders.ingest.mockResolvedValue({
      orderId: randomUUID(),
      status: 'RECEIVED',
    });
  });
  const post = (body: unknown = input) =>
    fetch(base, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': rawKey,
        'x-idempotency-key': 'test-order-1',
      },
      body: JSON.stringify(body),
    });
  it('authenticates the readable channel entry and rejects injected scope and invalid SKU lines', async () => {
    entry.options.mockResolvedValue({ products: [], locations: [] });
    const options = await fetch(`${base}/entry-options`, {
      headers: { 'x-api-key': rawKey },
    });
    expect(options.status).toBe(200);
    expect(entry.options).toHaveBeenCalledWith(principal);
    expect((await fetch(`${base}/entry-options`)).status).toBe(401);
    const {
      toProvinceCode: unusedProvince,
      toWardCode: unusedWard,
      ...rest
    } = input;
    void unusedProvince;
    void unusedWard;
    const body = {
      ...rest,
      provinceName: 'Hà Nội',
      wardName: 'Ba Đình',
      items: [{ sku: 'AO-001', qty: 1, unitPrice: '100000' }],
    };
    entry.create.mockResolvedValue({
      orderId: randomUUID(),
      status: 'RECEIVED',
    });
    const send = (payload: unknown) =>
      fetch(`${base}/entry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': rawKey,
          'x-idempotency-key': 'human-1',
        },
        body: JSON.stringify(payload),
      });
    expect((await send(body)).status).toBe(202);
    expect(entry.create).toHaveBeenCalledWith(
      principal,
      'human-1',
      expect.objectContaining({ provinceName: 'Hà Nội', items: body.items }),
    );
    entry.create.mockClear();
    expect((await send({ ...body, tenantId })).status).toBe(400);
    expect(
      (
        await send({
          ...body,
          items: [{ sku: 'AO-001', qty: 0, unitPrice: '1.5' }],
        })
      ).status,
    ).toBe(400);
    expect(entry.create).not.toHaveBeenCalled();
  });
  it('returns 202 in the standard envelope with orders:write and verified identity', async () => {
    const response = await post();
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { status: 'RECEIVED' },
    });
    expect(auth.authenticate).toHaveBeenCalledWith(rawKey, ['orders:write']);
    expect(orders.ingest).toHaveBeenCalledWith(
      principal,
      'test-order-1',
      expect.objectContaining(input),
    );
  });
  it.each([
    { recipientPhone: '123' },
    { recipientAddress: '   ' },
    { codAmount: '-1' },
    { codAmount: '0.5' },
    { items: [] },
    { items: [null] },
    { items: ['not-an-item'] },
    { tenantId: randomUUID() },
  ])(
    'rejects invalid or caller-supplied identity fields: %j',
    async (invalid) => {
      expect((await post({ ...input, ...invalid })).status).toBe(400);
      expect(orders.ingest).not.toHaveBeenCalled();
    },
  );
  it.each([
    ['AUTHENTICATION', 'AUTH.UNAUTHENTICATED', 401],
    ['AUTHORIZATION', 'AUTH.FORBIDDEN', 403],
  ] as const)('preserves %s failures', async (category, code, status) => {
    auth.authenticate.mockRejectedValue(
      new ApplicationError({ category, code, message: code }),
    );
    expect((await post()).status).toBe(status);
    expect(orders.ingest).not.toHaveBeenCalled();
  });
  it.each([
    ['BUSINESS_RULE', 'ORDERS.PAYMENT_REQUIRED', 402],
    ['CONFLICT', 'ORDERS.IDEMPOTENCY_CONFLICT', 409],
  ] as const)(
    'maps %s errors to the documented status',
    async (category, code, status) => {
      orders.ingest.mockRejectedValue(
        new ApplicationError({
          category,
          code,
          message: code,
          messageKey: `orders.${code.split('.').at(-1)}`,
        }),
      );
      const response = await post();
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({
        success: false,
        error: { code },
      });
    },
  );
  it('publishes request headers, the accepted envelope and all failure statuses in Swagger', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .addApiKey(
          { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
          'apiKey',
        )
        .build(),
    );
    const operation = document.paths['/api/v1/ingest/orders']?.post;
    expect(Object.keys(operation?.responses ?? {})).toEqual(
      expect.arrayContaining(['202', '400', '401', '402', '403', '409', '413']),
    );
    expect(operation?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'X-Idempotency-Key', required: true }),
      ]),
    );
  });
});

const hasDb = Boolean(
  process.env['ORDERS_TEST_OWNER_URL'] && process.env['ORDERS_TEST_APP_URL'],
);
(hasDb ? describe : describe.skip)(
  'SS-1167 order intake HTTP + PostgreSQL end to end',
  () => {
    let app: INestApplication;
    let owner: PrismaClient;
    let db: PrismaService;
    let endpoint: string;
    beforeAll(async () => {
      for (const name of ['ORDERS_TEST_OWNER_URL', 'ORDERS_TEST_APP_URL']) {
        if (!new URL(process.env[name] ?? '').pathname.endsWith('_test'))
          throw new Error('Use a dedicated *_test database');
      }
      owner = new PrismaClient({
        datasources: { db: { url: process.env['ORDERS_TEST_OWNER_URL'] } },
      });
      db = new PrismaService({
        datasources: { db: { url: process.env['ORDERS_TEST_APP_URL'] } },
      });
      // Pre-activated seller fixture only; request transactions use the restricted API role.
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.tenant.create({
          data: {
            id: tenantId,
            slug: tenantId,
            name: 'HTTP test seller',
            status: 'ACTIVE',
            serviceStatus: 'ACTIVE',
          },
        });
      });
      await owner.product.create({
        data: {
          id: productId,
          tenantId,
          sku: 'HTTP-SKU',
          name: 'HTTP test product',
          weightG: 100,
          lengthCm: '10',
          widthCm: '10',
          heightCm: '10',
          declaredValue: '100000',
        },
      });
      await owner.tenantApiKey.create({
        data: {
          id: apiKeyId,
          tenantId,
          name: 'HTTP test key',
          keyPrefix: randomUUID().replaceAll('-', '').slice(0, 16),
          keyHash: 'test-only',
          scopes: ['orders:write'],
        },
      });
      const module = await Test.createTestingModule({
        imports: [OrdersModule],
        controllers: [OrderIngestController],
        providers: [
          { provide: IamService, useValue: { authenticate: jest.fn() } },
          {
            provide: ApiKeyAuthService,
            useValue: { authenticate: jest.fn().mockResolvedValue(principal) },
          },
          I18nMessageService,
          { provide: APP_GUARD, useClass: AuthGuard },
          { provide: APP_FILTER, useClass: HttpExceptionFilter },
          { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
        ],
      })
        .overrideProvider(PrismaService)
        .useValue(db)
        .compile();
      app = module.createNestApplication();
      app.useGlobalPipes(
        new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      );
      await app.listen(0, '127.0.0.1');
      endpoint = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/ingest/orders`;
    });
    afterAll(async () => {
      await app?.close();
      if (owner) {
        await owner.outboxEvent.deleteMany({ where: { tenantId } });
        await owner.idempotencyKey.deleteMany({ where: { tenantId } });
        await owner.orderItem.deleteMany({ where: { tenantId } });
        await owner.order.deleteMany({ where: { tenantId } });
        await owner.tenantApiKey.deleteMany({ where: { tenantId } });
        await owner.product.deleteMany({ where: { tenantId } });
        await owner.tenant.deleteMany({ where: { id: tenantId } });
        await owner.$disconnect();
      }
      await db?.$disconnect();
    });
    it('two HTTP requests with the same key persist exactly one order and the original reference', async () => {
      const headers = {
        'content-type': 'application/json',
        'x-api-key': rawKey,
        'x-idempotency-key': randomUUID(),
      };
      const responses = await Promise.all([
        fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(input),
        }),
        fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(input),
        }),
      ]);
      expect(responses.map((response) => response.status)).toEqual([202, 202]);
      const bodies = await Promise.all(
        responses.map(
          async (response) =>
            (await response.json()) as {
              data: { orderId: string; status: string; replayed?: boolean };
            },
        ),
      );
      expect(bodies).toHaveLength(2);
      expect(bodies[0]?.data.orderId).toBe(bodies[1]?.data.orderId);
      expect(bodies.filter((body) => body.data.replayed)).toHaveLength(1);
      expect(await owner.order.count({ where: { tenantId } })).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { tenantId, type: 'order.received' },
        }),
      ).toBe(1);
      const conflict = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...input, codAmount: '0' }),
      });
      expect(conflict.status).toBe(409);
      expect(await owner.order.count({ where: { tenantId } })).toBe(1);
      jest
        .spyOn(app.get(BillingFacade), 'canAcceptOrder')
        .mockResolvedValueOnce(false);
      const blocked = await fetch(endpoint, {
        method: 'POST',
        headers: { ...headers, 'x-idempotency-key': randomUUID() },
        body: JSON.stringify({ ...input, externalOrderCode: 'BLOCKED' }),
      });
      expect(blocked.status).toBe(402);
      expect(await blocked.json()).toMatchObject({
        error: {
          code: 'ORDERS.PAYMENT_REQUIRED',
          details: { paymentPath: '/billing' },
        },
      });
      expect(await owner.order.count({ where: { tenantId } })).toBe(1);
    });
  },
);
