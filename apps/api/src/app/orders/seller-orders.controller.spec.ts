import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import {
  AuthGuard,
  IamService,
  OrcaActionGuard,
  type AuthPrincipal,
  type AuthRole,
  ApiKeyManagementService,
} from '@orca/iam';
import {
  OrderImportService,
  OrdersService,
  SellerOrdersService,
  SellerSheetConnectionService,
  ManagedSheetSetupService,
} from '@orca/orders';
import { ApplicationError } from '@orca/shared';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { SellerOrdersController } from './seller-orders.controller';

const tenantId = randomUUID();
const userId = randomUUID();
const orderId = randomUUID();
function actor(role: AuthRole): AuthPrincipal {
  const seller = role.startsWith('SELLER_');
  return {
    userId,
    tenantId: seller ? tenantId : null,
    actorScope: seller ? 'TENANT' : 'PLATFORM',
    roles: [role],
    email: 'test@example.test',
    fullName: 'Test',
    phone: null,
    avatarUrl: null,
    permissions: [],
    sessionId: randomUUID(),
    warehouseIds: [randomUUID()],
  };
}
const input = {
  externalOrderCode: 'manual-1',
  sourceChannel: 'manual',
  recipientName: 'Test receiver',
  recipientPhone: '0900000000',
  recipientAddress: 'Test address',
  toProvinceCode: '01',
  toWardCode: '00001',
  codAmount: '0',
  declaredValue: '0',
  customerShippingFee: '0',
  shippingFeePayer: 'SENDER',
  items: [{ productId: randomUUID(), qty: 1, unitPrice: '0' }],
};
describe('Seller orders session HTTP authorization and contract', () => {
  let app: INestApplication;
  let base: string;
  const auth = { authenticate: jest.fn() };
  const orders = { ingest: jest.fn() };
  const reader = { list: jest.fn(), detail: jest.fn() };
  const sheetConnection = { get: jest.fn() };
  const managedSheets = { create: jest.fn() };
  const channelKeys = { issueKey: jest.fn() };
  const importer = {
    import: jest.fn(),
    template: jest.fn(),
    locations: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [SellerOrdersController],
      providers: [
        { provide: IamService, useValue: auth },
        { provide: OrdersService, useValue: orders },
        { provide: SellerOrdersService, useValue: reader },
        { provide: SellerSheetConnectionService, useValue: sheetConnection },
        { provide: ManagedSheetSetupService, useValue: managedSheets },
        { provide: ApiKeyManagementService, useValue: channelKeys },
        { provide: OrderImportService, useValue: importer },
        OrcaActionGuard,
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
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/orders`;
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    auth.authenticate.mockResolvedValue(actor('SELLER_OWNER'));
    orders.ingest.mockResolvedValue({ orderId, status: 'RECEIVED' });
    reader.list.mockResolvedValue({
      items: [],
      pagination: { limit: 50, hasNext: false, nextCursor: null },
    });
    reader.detail.mockResolvedValue({ id: orderId });
    importer.template.mockResolvedValue({
      fileName: 'orca-orders.xlsx',
      contentBase64: '',
    });
    importer.import.mockResolvedValue({ items: [], accepted: 0, rejected: 0 });
    importer.locations.mockResolvedValue([]);
  });
  const get = (path = '') =>
    fetch(`${base}${path}`, {
      headers: { Authorization: 'Bearer test-session' },
    });
  it('provisions only for Owner, using the authenticated email and a scoped server-side key', async () => {
    const pending = { status: 'NOT_CONFIGURED' };
    sheetConnection.get.mockResolvedValue(pending);
    channelKeys.issueKey.mockResolvedValue({
      rawKey: 'server-only',
      apiKey: { id: 'key-id' },
    });
    managedSheets.create.mockImplementation(
      async (
        _context: unknown,
        _email: string,
        issue: () => Promise<unknown>,
      ) => issue(),
    );
    const request = () =>
      fetch(`${base}/sheet-connection`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-session',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          tenantId: randomUUID(),
          ownerEmail: 'foreign@example.test',
        }),
      });
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain('server-only');
    expect(managedSheets.create).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId, sellerUserId: userId }),
      'test@example.test',
      expect.any(Function),
    );
    expect(channelKeys.issueKey).toHaveBeenCalledWith(
      expect.objectContaining({ userId, tenantId }),
      { name: 'ORCA managed Google Sheets', scopes: ['orders:write'] },
    );
    for (const role of [
      'SELLER_STAFF',
      'ORCA_ADMIN',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
      'WAREHOUSE_STAFF',
      'ORCA_ACCOUNTANT',
    ] as const) {
      auth.authenticate.mockResolvedValue(actor(role));
      expect((await request()).status).toBe(403);
    }
    expect(managedSheets.create).toHaveBeenCalledTimes(1);
    auth.authenticate.mockResolvedValue(actor('SELLER_OWNER'));
    sheetConnection.get.mockResolvedValue({ status: 'CONFIGURED' });
    expect((await request()).status).toBe(200);
    expect(managedSheets.create).toHaveBeenCalledTimes(1);
    sheetConnection.get.mockResolvedValue({
      status: 'CONFIGURED',
      upgradeAvailable: true,
    });
    expect((await request()).status).toBe(200);
    expect(managedSheets.create).toHaveBeenCalledTimes(2);
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
  ] as const)(
    'exposes the configured sheet only to Seller Owner: %s',
    async (role) => {
      auth.authenticate.mockResolvedValue(actor(role));
      sheetConnection.get.mockResolvedValue({
        status: 'NOT_CONFIGURED',
        spreadsheetUrl: null,
        name: null,
        pollIntervalSeconds: null,
        lastOrderReceivedAt: null,
      });
      const response = await get('/sheet-connection?tenantId=foreign-seller');
      expect(response.status).toBe(role === 'SELLER_OWNER' ? 200 : 403);
      if (role === 'SELLER_OWNER') {
        expect(await response.json()).toMatchObject({
          success: true,
          data: { status: 'NOT_CONFIGURED' },
        });
        expect(sheetConnection.get).toHaveBeenCalledWith(
          expect.objectContaining({ tenantId, sellerUserId: userId }),
        );
      } else expect(sheetConnection.get).not.toHaveBeenCalled();
    },
  );
  const post = (body: unknown = input) =>
    fetch(base, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-session',
        'Content-Type': 'application/json',
        'X-Idempotency-Key': 'manual.http-test',
      },
      body: JSON.stringify(body),
    });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
  ] as const)('enforces read and create grants for %s', async (role) => {
    auth.authenticate.mockResolvedValue(actor(role));
    expect((await get()).status).toBe(role.startsWith('SELLER_') ? 200 : 403);
    expect((await post()).status).toBe(role === 'SELLER_OWNER' ? 202 : 403);
    if (role.startsWith('SELLER_'))
      expect(reader.list).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          sellerUserId: userId,
          action: 'orders.read',
        }),
        expect.anything(),
        role === 'SELLER_OWNER',
      );
    if (role !== 'SELLER_OWNER') expect(orders.ingest).not.toHaveBeenCalled();
    expect((await get('/locations')).status).toBe(
      role === 'SELLER_OWNER' ? 200 : 403,
    );
    expect((await get('/import-template')).status).toBe(
      role === 'SELLER_OWNER' ? 200 : 403,
    );
    expect((await get('/sheet-template')).status).toBe(
      role === 'SELLER_OWNER' ? 200 : 403,
    );
  });
  it('uses session identity and the same durable ingest contract for manual orders', async () => {
    const response = await post();
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { orderId, status: 'RECEIVED' },
    });
    expect(orders.ingest).toHaveBeenCalledWith(
      {
        actorScope: 'TENANT',
        tenantId,
        sellerUserId: userId,
        action: 'orders.create',
      },
      'manual.http-test',
      expect.objectContaining(input),
    );
    const list = await get('?status=RECEIVED&channel=manual&limit=10');
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      success: true,
      data: [],
      meta: { pagination: { limit: 50 } },
    });
  });
  it.each([
    { tenantId: randomUUID() },
    { warehouseId: randomUUID() },
    { recipientPhone: '123' },
    { codAmount: '1.25' },
    { items: [] },
  ])('rejects invalid input %j before persistence', async (invalid) => {
    expect((await post({ ...input, ...invalid })).status).toBe(400);
    expect(orders.ingest).not.toHaveBeenCalled();
  });
  it('rejects invalid filters/UUIDs, unauthenticated, legacy and mixed-scope principals', async () => {
    expect((await get('?status=BOGUS')).status).toBe(400);
    expect((await get('?limit=101')).status).toBe(400);
    expect((await get('/not-a-uuid')).status).toBe(400);
    auth.authenticate.mockResolvedValue(actor('TENANT_ADMIN'));
    expect((await get()).status).toBe(403);
    auth.authenticate.mockResolvedValue({
      ...actor('SELLER_OWNER'),
      roles: ['SELLER_OWNER', 'ORCA_ADMIN'],
    });
    expect((await get()).status).toBe(403);
    auth.authenticate.mockRejectedValue(
      new ApplicationError({
        category: 'AUTHENTICATION',
        code: 'AUTH.UNAUTHENTICATED',
        message: 'Unauthorized',
      }),
    );
    expect((await get()).status).toBe(401);
  });
  it('Owner alone can download/import and receives per-row results', async () => {
    const file = new FormData();
    file.set('file', new Blob(['test workbook']), 'orders.xlsx');
    expect(
      (
        await fetch(`${base}/import`, {
          method: 'POST',
          headers: { Authorization: 'Bearer test-session' },
          body: file,
        })
      ).status,
    ).toBe(200);
    expect(importer.import).toHaveBeenCalledWith(
      expect.objectContaining({ sellerUserId: userId }),
      expect.any(Buffer),
    );
    expect((await get('/import-template')).status).toBe(200);
    auth.authenticate.mockResolvedValue(actor('SELLER_STAFF'));
    expect((await get('/import-template')).status).toBe(403);
    expect(
      (
        await fetch(`${base}/import`, {
          method: 'POST',
          headers: { Authorization: 'Bearer test-session' },
          body: file,
        })
      ).status,
    ).toBe(403);
  });
  it('rejects missing, wrong-extension and oversized upload before import', async () => {
    expect(
      (
        await fetch(`${base}/import`, {
          method: 'POST',
          headers: { Authorization: 'Bearer test-session' },
          body: new FormData(),
        })
      ).status,
    ).toBe(400);
    for (const [name, bytes, status] of [
      ['orders.csv', 10, 400],
      ['orders.xlsx', 1024 * 1024 + 1, 413],
    ] as const) {
      const file = new FormData();
      file.set('file', new Blob([new Uint8Array(bytes)]), name);
      expect(
        (
          await fetch(`${base}/import`, {
            method: 'POST',
            headers: { Authorization: 'Bearer test-session' },
            body: file,
          })
        ).status,
      ).toBe(status);
    }
    expect(importer.import).not.toHaveBeenCalled();
  });
  it('publishes Swagger operations for list/detail/manual/template/multipart import', () => {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    expect(doc.paths['/api/v1/orders']?.post?.responses['202']).toBeDefined();
    expect(doc.paths['/api/v1/orders/import']?.post?.requestBody).toBeDefined();
    expect(
      doc.paths['/api/v1/orders/{id}']?.get?.responses['404'],
    ).toBeDefined();
  });
});
