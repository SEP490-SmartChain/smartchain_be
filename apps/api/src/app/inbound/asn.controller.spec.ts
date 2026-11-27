import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import {
  AllocationSuggestionService,
  AsnArrivalService,
  AsnService,
  ReceiptCountService,
} from '@orca/inventory';
import { ApplicationError } from '@orca/shared';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nModule } from '../common/i18n/i18n.module';
import { AsnController } from './asn.controller';
import { WarehouseAsnsController } from './warehouse-asns.controller';
const id = '00000000-0000-4000-8000-000000000001';
const warehouseId = '00000000-0000-4000-8000-000000000002';
const seller: AuthPrincipal = {
  userId: id,
  tenantId: id,
  actorScope: 'TENANT',
  roles: ['SELLER_OWNER'],
  permissions: [],
  email: 'asn@example.test',
  fullName: 'ASN tester',
  phone: null,
  avatarUrl: null,
  sessionId: id,
};
const headers = {
  authorization: 'Bearer synthetic-test',
  'content-type': 'application/json',
};
const body = {
  operationKey: id,
  warehouseId,
  cartonCount: 2,
  lines: [{ productId: id, declaredQty: 10 }],
};
describe('ASN HTTP authorization and input contract', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const arrivals = { checkIn: jest.fn() };
  const counts = { get: jest.fn(), record: jest.fn() };
  const allocationSuggestions = { getSuggestion: jest.fn() };
  const asns = {
    create: jest.fn(),
    update: jest.fn(),
    submit: jest.fn(),
    cancel: jest.fn(),
    get: jest.fn(),
    list: jest.fn(),
    skuOptions: jest.fn(),
    warehouseOptions: jest.fn(),
    warehouseStorageCapacity: jest.fn(),
    submitCheck: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [I18nModule],
      controllers: [AsnController, WarehouseAsnsController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: AsnService, useValue: asns },
        { provide: AsnArrivalService, useValue: arrivals },
        { provide: ReceiptCountService, useValue: counts },
        {
          provide: AllocationSuggestionService,
          useValue: allocationSuggestions,
        },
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
    for (const method of [
      asns.create,
      asns.update,
      asns.submit,
      asns.cancel,
      asns.get,
    ])
      method.mockResolvedValue({ id });
    asns.list.mockResolvedValue({
      items: [],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    asns.skuOptions.mockResolvedValue({
      items: [],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    asns.warehouseOptions.mockResolvedValue({
      items: [],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
  });
  const post = (path: string, payload: unknown) =>
    fetch(`${url}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
  const arrivalPath = `/warehouses/${warehouseId}/asns/${id}/arrival`;
  const countPath = `/warehouses/${warehouseId}/asns/${id}/receiving/counts`;
  const countInput = {
    operationKey: id,
    expectedVersion: 1,
    inboundLineId: id,
    receivedQty: 5,
    lots: [{ lotCode: 'PHYSICAL', receivedQty: 5 }],
  };
  function warehouseStaff() {
    iam.authenticate.mockResolvedValue({
      ...seller,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: ['WAREHOUSE_STAFF'],
      warehouseIds: [warehouseId],
    });
  }
  it.each(['SELLER_OWNER', 'SELLER_STAFF'] as const)(
    'returns only the requested warehouse capacity for %s',
    async (role) => {
      iam.authenticate.mockResolvedValue({ ...seller, roles: [role] });
      const capacity = { warehouseId, availableVolumeM3: '8.125000' };
      asns.warehouseStorageCapacity.mockResolvedValue(capacity);
      const response = await fetch(
        `${url}/asns/warehouses/${warehouseId}/storage-capacity`,
        { headers },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.json()).toEqual({
        success: true,
        data: capacity,
        meta: expect.any(Object),
      });
      expect(asns.warehouseStorageCapacity).toHaveBeenCalledWith(
        warehouseId,
        expect.objectContaining({
          actorScope: 'TENANT',
          tenantId: seller.tenantId,
          action: 'asn.create',
        }),
      );
    },
  );
  it('rejects a malformed warehouse ID and rejects platform access to seller capacity', async () => {
    const malformed = await fetch(
      `${url}/asns/warehouses/invalid/storage-capacity`,
      { headers },
    );
    expect(malformed.status).toBe(400);
    warehouseStaff();
    const forbidden = await fetch(
      `${url}/asns/warehouses/${warehouseId}/storage-capacity`,
      { headers },
    );
    expect(forbidden.status).toBe(403);
    expect(asns.warehouseStorageCapacity).not.toHaveBeenCalled();
  });
  it('returns the scoped draft comparison without caching it', async () => {
    const comparison = {
      warehouseId,
      warehouseAllowance: 1,
      occupiedWarehouseCount: 1,
      projectedWarehouseCount: 2,
      declaredVolumeM3: '1.5',
      availableVolumeM3: '1',
      volumeFits: false,
    };
    asns.submitCheck.mockResolvedValue(comparison);
    const response = await fetch(`${url}/asns/${id}/submit-check`, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({
      success: true,
      data: comparison,
    });
    expect(asns.submitCheck).toHaveBeenCalledWith(
      id,
      expect.objectContaining({
        tenantId: seller.tenantId,
        action: 'asn.create',
      }),
    );
  });
  it.each([
    [
      'vi',
      'Gói đang dùng cho phép tối đa 1 kho. Gửi phiếu này sẽ nâng tổng số kho lên 2.',
    ],
    [
      'en',
      'Your warehouse limit is 1. Sending this ASN would bring your total to 2.',
    ],
  ])('localizes the quota conflict for %s', async (locale, message) => {
    const quota = {
      warehouseAllowance: 1,
      occupiedWarehouseCount: 1,
      projectedWarehouseCount: 2,
    };
    asns.submit.mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'INBOUND.ASN_WAREHOUSE_LIMIT_EXCEEDED',
        message: 'Warehouse allowance exceeded.',
        messageKey: 'inbound.asnWarehouseLimitExceeded',
        messageArgs: quota,
        details: quota,
      }),
    );
    const response = await fetch(`${url}/asns/${id}/submit`, {
      method: 'POST',
      headers: { ...headers, 'accept-language': locale },
      body: JSON.stringify({ version: 1 }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      success: false,
      error: {
        code: 'INBOUND.ASN_WAREHOUSE_LIMIT_EXCEEDED',
        message,
        details: quota,
      },
    });
  });
  it.each(['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'] as const)(
    'keeps declarations out of warehouse list/detail and blocks seller read bypass for %s',
    async (role) => {
      iam.authenticate.mockResolvedValue({
        ...seller,
        tenantId: null,
        actorScope: 'PLATFORM',
        roles: [role],
        warehouseIds: [warehouseId],
      });
      const row = {
        id,
        warehouseId,
        asnCode: 'ASN-PHYSICAL',
        reinspectionRequired: true,
        expectedArrivalAt: '2026-10-16T02:00:00.000Z',
        receiptIds: [id],
        status: 'RECEIVING',
        version: 2,
        arrivedAt: '2026-10-11T08:00:00.000Z',
        tenantId: id,
        createdByUserId: id,
        cartonCount: 9,
        cartonLabelRefs: ['ASN-PHYSICAL:C001'],
        externalReference: 'Private seller reference',
        lines: [
          {
            id,
            lineNo: 1,
            sku: 'SKU',
            productName: 'Product',
            receivedQty: 7,
            declaredQty: 10,
            declaredLotCode: 'DECLARED-LOT',
            declaredExpiryOn: '2027-01-01',
            declaredValue: '10000',
          },
        ],
      };
      asns.get.mockResolvedValue(row);
      asns.list.mockResolvedValue({
        items: [row],
        pagination: { limit: 20, hasNext: false, nextCursor: null },
      });
      const expected = {
        id,
        warehouseId,
        asnCode: row.asnCode,
        status: row.status,
        reinspectionRequired: true,
        receiptIds: [id],
        version: 2,
        arrivedAt: row.arrivedAt,
        expectedArrivalAt: row.expectedArrivalAt,
        lines: [
          { id, lineNo: 1, sku: 'SKU', productName: 'Product', receivedQty: 7 },
        ],
      };
      const list = await fetch(`${url}/warehouses/${warehouseId}/asns`, {
        headers,
      });
      expect(list.status).toBe(200);
      expect(((await list.json()) as { data: unknown }).data).toEqual([
        expected,
      ]);
      const detail = await fetch(
        `${url}/warehouses/${warehouseId}/asns/${id}`,
        { headers },
      );
      expect(detail.status).toBe(200);
      expect(((await detail.json()) as { data: unknown }).data).toEqual(
        expected,
      );
      expect(
        (await fetch(`${url}/asns?warehouseId=${warehouseId}`, { headers }))
          .status,
      ).toBe(403);
      expect((await fetch(`${url}/asns/${id}`, { headers })).status).toBe(403);
    },
  );
  it('preserves declared lines for the authenticated Seller directory and detail', async () => {
    const row = {
      id,
      lines: [{ declaredQty: 10, declaredLotCode: 'Seller lot' }],
    };
    asns.list.mockResolvedValue({
      items: [row],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    asns.get.mockResolvedValue(row);
    const list = await fetch(`${url}/asns`, { headers });
    expect(list.status).toBe(200);
    expect(((await list.json()) as { data: unknown }).data).toEqual([row]);
    expect(
      (
        (await (await fetch(`${url}/asns/${id}`, { headers })).json()) as {
          data: unknown;
        }
      ).data,
    ).toEqual(row);
  });
  it('routes actual count with the authenticated Staff and selected warehouse only', async () => {
    warehouseStaff();
    counts.record.mockResolvedValue({ id, receivedQty: 5 });
    const response = await post(countPath, countInput);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { id, receivedQty: 5 },
    });
    expect(counts.record).toHaveBeenCalledWith(id, countInput, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'asn_count.create',
    });
  });
  it.each([
    { receivedQty: -1 },
    { receivedQty: 1.5 },
    { receivedQty: 1000001 },
    { expectedVersion: 0 },
    { operationKey: 'invalid' },
    { inboundLineId: 'invalid' },
    { lots: [{ lotCode: '', receivedQty: 5 }] },
    { lots: [{ lotCode: 'L', receivedQty: 0 }] },
    { lots: [{ lotCode: 'L', receivedQty: 5, expiresOn: '2026-02-30' }] },
    {
      lots: [
        { lotCode: 'L', receivedQty: 5, expiresOn: '2026-12-01T00:00:00Z' },
      ],
    },
    { tenantId: id },
    { acceptedQty: 5 },
    { approvedByPlatformUserId: id },
  ])('rejects invalid or authority-bearing count input %j', async (patch) => {
    warehouseStaff();
    const response = await post(countPath, { ...countInput, ...patch });
    expect(response.status).toBe(400);
    expect(counts.record).not.toHaveBeenCalled();
  });
  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
  ] as const)('denies count write for %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      roles: [role],
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
      tenantId: role.startsWith('SELLER') ? id : null,
      warehouseIds: [warehouseId],
    });
    expect((await post(countPath, countInput)).status).toBe(403);
    expect(counts.record).not.toHaveBeenCalled();
  });
  it('allows Manager to read actual counts without receiving financial fields', async () => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      roles: ['WAREHOUSE_MANAGER'],
      actorScope: 'PLATFORM',
      tenantId: null,
      warehouseIds: [warehouseId],
    });
    counts.get.mockResolvedValue({ receiptId: id, version: 1, lines: [] });
    const response = await fetch(
      `${url}/warehouses/${warehouseId}/asns/${id}/receiving`,
      { headers },
    );
    expect(response.status).toBe(200);
    expect(counts.get).toHaveBeenCalledWith(id, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      warehouseId,
      action: 'asn.read',
    });
  });
  it('maps a count conflict into a stable public error without Prisma internals', async () => {
    warehouseStaff();
    counts.record.mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'INBOUND.COUNT_STALE',
        message: 'Reload',
        messageKey: 'inbound.countConflict',
      }),
    );
    const response = await post(countPath, countInput);
    expect(response.status).toBe(409);
    const result = await response.json();
    expect(result).toMatchObject({ error: { code: 'INBOUND.COUNT_STALE' } });
    expect(result).not.toHaveProperty('error.cause');
  });
  it('returns the check-in envelope and derives warehouse/actor scope from identity', async () => {
    warehouseStaff();
    arrivals.checkIn.mockResolvedValue({
      asnId: id,
      asnCode: 'ASN-TEST',
      receiptId: id,
      warehouseId,
      arrivedAt: new Date('2026-10-11T08:00:00Z'),
      version: 2,
    });

    const response = await post(arrivalPath, { version: 1 });
    const result = await response.json();

    expect(response.status).toBe(200);
    expect(result).toMatchObject({
      success: true,
      data: { asnId: id, arrivedAt: '2026-10-11T08:00:00.000Z', version: 2 },
    });
    expect(arrivals.checkIn).toHaveBeenCalledWith(id, 1, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      action: 'asn_arrival.create',
      warehouseId,
    });
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
  ])('denies check-in for %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: [role],
      warehouseIds: [warehouseId],
    });

    expect((await post(arrivalPath, { version: 1 })).status).toBe(403);
    expect(arrivals.checkIn).not.toHaveBeenCalled();
  });
  it.each([
    { version: 0 },
    { version: 1.5 },
    { version: 2147483648 },
    { version: 1, tenantId: id },
    { version: 1, arrivedAt: '2026-10-11T08:00:00Z' },
    { version: 1, warehouseId: id },
  ])('rejects invalid check-in payload %j', async (input) => {
    warehouseStaff();

    expect((await post(arrivalPath, input)).status).toBe(400);
    expect(arrivals.checkIn).not.toHaveBeenCalled();
  });
  it('denies a Staff check-in outside assigned warehouses', async () => {
    warehouseStaff();

    expect(
      (await post(`/warehouses/${id}/asns/${id}/arrival`, { version: 1 }))
        .status,
    ).toBe(403);
    expect(arrivals.checkIn).not.toHaveBeenCalled();
  });
  it('requires authentication for check-in', async () => {
    expect(
      (
        await fetch(`${url}${arrivalPath}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ version: 1 }),
        })
      ).status,
    ).toBe(401);
    expect(arrivals.checkIn).not.toHaveBeenCalled();
  });
  it('maps stale check-in into a recoverable conflict envelope', async () => {
    warehouseStaff();
    arrivals.checkIn.mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'INBOUND.ASN_VERSION_CONFLICT',
        message: 'Reload the ASN.',
      }),
    );

    const response = await post(arrivalPath, { version: 1 });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'INBOUND.ASN_VERSION_CONFLICT', statusCode: 409 },
    });
  });
  it.each(['SELLER_OWNER', 'SELLER_STAFF'] as const)(
    '%s creates a draft using authenticated tenant only',
    async (role) => {
      iam.authenticate.mockResolvedValue({ ...seller, roles: [role] });
      const response = await post('/asns', body);
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        success: true,
        data: { id },
      });
      expect(asns.create).toHaveBeenCalledWith(
        expect.objectContaining(body),
        expect.objectContaining({
          actorScope: 'TENANT',
          tenantId: id,
          sellerUserId: id,
          warehouseId,
          action: 'asn.create',
        }),
      );
    },
  );
  it.each([
    { ...body, tenantId: warehouseId },
    { ...body, ownershipScope: 'PLATFORM' },
    { ...body, cartonCount: 0 },
    { ...body, cartonCount: 1001 },
    { ...body, warehouseId: 'invalid' },
    { ...body, lines: [] },
    { ...body, lines: [{ productId: id, declaredQty: 0 }] },
    { ...body, lines: [{ productId: id, declaredQty: 1.2 }] },
    {
      ...body,
      lines: [
        { productId: id, declaredQty: 1, declaredExpiryOn: '2026-02-30' },
      ],
    },
    {
      ...body,
      lines: [
        {
          productId: id,
          declaredQty: 1,
          declaredExpiryOn: '2026-10-10T00:00:00Z',
        },
      ],
    },
  ])(
    'rejects invalid/injected input with no call to persistence',
    async (payload) => {
      expect((await post('/asns', payload)).status).toBe(400);
      expect(asns.create).not.toHaveBeenCalled();
    },
  );
  it('preserves a valid date-only expiry instead of shifting time zones', async () => {
    expect(
      (
        await post('/asns', {
          ...body,
          lines: [
            { productId: id, declaredQty: 1, declaredExpiryOn: '2027-01-01' },
          ],
        })
      ).status,
    ).toBe(201);
    expect(asns.create.mock.calls[0]?.[0].lines[0].declaredExpiryOn).toBe(
      '2027-01-01',
    );
  });
  it('accepts explicit null to clear the optional expected arrival date', async () => {
    const response = await fetch(`${url}/asns/${id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ version: 1, expectedArrivalAt: null }),
    });
    expect(response.status).toBe(200);
    expect(asns.update).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ version: 1, expectedArrivalAt: null }),
      expect.anything(),
    );
  });
  it.each([{ cartonCount: null }, { lines: null }])(
    'rejects explicit null for non-nullable draft edits',
    async (changes) => {
      const response = await fetch(`${url}/asns/${id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ version: 1, ...changes }),
      });
      expect(response.status).toBe(400);
      expect(asns.update).not.toHaveBeenCalled();
    },
  );
  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
  ] as const)('%s cannot create a seller ASN', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: [role],
      warehouseIds: [warehouseId],
    });
    expect((await post('/asns', body)).status).toBe(403);
    expect(asns.create).not.toHaveBeenCalled();
  });
  it('requires authentication', async () => {
    expect((await fetch(`${url}/asns`)).status).toBe(401);
    expect(asns.list).not.toHaveBeenCalled();
  });
  it('denies mixed-scope roles', async () => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      roles: ['SELLER_OWNER', 'ORCA_ADMIN'],
    });
    expect((await post('/asns', body)).status).toBe(403);
  });
  it('returns SKU options via its static route and standard pagination envelope', async () => {
    expect(
      (await fetch(`${url}/asns/sku-options?limit=20`, { headers })).status,
    ).toBe(200);
    expect(asns.skuOptions).toHaveBeenCalled();
    expect(asns.get).not.toHaveBeenCalled();
  });
  it.each(['SELLER_OWNER', 'SELLER_STAFF'] as const)(
    'returns warehouse options with no-store header for %s',
    async (role) => {
      iam.authenticate.mockResolvedValue({ ...seller, roles: [role] });
      asns.warehouseOptions.mockResolvedValue({
        items: [{ id: warehouseId, code: 'HN-01', name: 'Ha Noi' }],
        pagination: { limit: 20, hasNext: false, nextCursor: null },
      });
      const response = await fetch(`${url}/asns/warehouse-options?limit=20`, {
        headers,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.json()).toMatchObject({
        success: true,
        data: [{ id: warehouseId, code: 'HN-01', name: 'Ha Noi' }],
      });
      expect(asns.warehouseOptions).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 20 }),
        expect.objectContaining({
          actorScope: 'TENANT',
          tenantId: id,
          action: 'asn.create',
        }),
      );
      expect(asns.get).not.toHaveBeenCalled();
    },
  );
  it('requires a nonblank cancellation reason and passes the version', async () => {
    expect(
      (await post(`/asns/${id}/cancel`, { version: 1, reason: '   ' })).status,
    ).toBe(400);
    expect(asns.cancel).not.toHaveBeenCalled();
    expect(
      (
        await post(`/asns/${id}/cancel`, {
          version: 1,
          reason: ' Seller changed plan ',
        })
      ).status,
    ).toBe(200);
    expect(asns.cancel).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ version: 1, reason: 'Seller changed plan' }),
      expect.objectContaining({ action: 'asn.update' }),
    );
  });
  it('a suspended seller cannot submit new intake', async () => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      sellerStatus: 'SUSPENDED',
    });
    expect((await post(`/asns/${id}/submit`, { version: 1 })).status).toBe(403);
    expect(asns.submit).not.toHaveBeenCalled();
  });
  it('assigned warehouse reads use the path warehouse, never an injected query grant', async () => {
    iam.authenticate.mockResolvedValue({
      ...seller,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: ['WAREHOUSE_STAFF'],
      warehouseIds: [warehouseId],
    });
    expect(
      (await fetch(`${url}/warehouses/${warehouseId}/asns`, { headers }))
        .status,
    ).toBe(200);
    expect(asns.list).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseId }),
      expect.objectContaining({
        actorScope: 'PLATFORM',
        platformUserId: id,
        warehouseId,
        action: 'asn.read',
      }),
    );
    asns.list.mockClear();
    expect(
      (
        await fetch(`${url}/warehouses/${id}/asns?warehouseId=${warehouseId}`, {
          headers,
        })
      ).status,
    ).toBe(403);
    expect(asns.list).not.toHaveBeenCalled();
  });

  it('returns allocation suggestion for valid query parameters', async () => {
    iam.authenticate.mockResolvedValueOnce(seller);
    allocationSuggestions.getSuggestion.mockResolvedValueOnce({
      productId: id,
      sku: 'SKU-01',
      productName: 'Sample Product',
      totalQuantity: 1000,
      declaredExpiryOn: '2027-06-30',
      daysUntilExpiry: 250,
      hasSufficientHistory: true,
      basis: 'HISTORICAL_VELOCITY_30D',
      allocations: [
        {
          warehouseId,
          warehouseCode: 'HN-01',
          warehouseName: 'Ha Noi Hub',
          region: 'NORTH',
          dailyVelocity: 10,
          sharePercent: 50,
          suggestedQty: 500,
          cappedByExpiry: false,
          maxSellableBeforeExpiry: null,
          redistributedQty: 0,
        },
      ],
      warnings: [],
    });

    const response = await fetch(
      `${url}/asns/allocation-suggestion?productId=${id}&totalQuantity=1000&declaredExpiryOn=2027-06-30`,
      { headers },
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      data: { allocations: Array<{ suggestedQty: number }> };
    };
    expect(payload.data.allocations).toHaveLength(1);
    expect(payload.data.allocations[0]?.suggestedQty).toBe(500);
  });
});
