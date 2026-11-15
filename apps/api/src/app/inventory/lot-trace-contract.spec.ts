import 'reflect-metadata';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
  type OperationObject,
  type SchemaObject,
} from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { FulfillmentOrderStatus, LotStatus } from '@prisma/client';

import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { LotRecallService, LotTraceService } from '@orca/inventory';
import { ApplicationError } from '@orca/shared';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { LotTraceController } from './lot-trace.controller';

const opsId = '00000000-0000-4000-8000-000000000001';
const wh = '00000000-0000-4000-8000-000000000002';
const lotId = '00000000-0000-4000-8000-000000000010';
const parcelId = '00000000-0000-4000-8000-000000000011';
const orderId = '00000000-0000-4000-8000-000000000012';
const pickerId = '00000000-0000-4000-8000-000000000013';
const shipmentId = '00000000-0000-4000-8000-000000000014';
const itemId = '00000000-0000-4000-8000-000000000015';
const nextCursor = '00000000-0000-4000-8000-000000000016';
const operationId = '00000000-0000-4000-8000-000000000017';
const pickId = '00000000-0000-4000-8000-000000000018';

const base = `/api/v1/warehouses/${wh}/trace`;
const lotPath = `${base}/lots/${lotId}`;
const parcelPath = `${base}/parcels/${parcelId}`;
const affectedPath = `${base}/lots/${lotId}/affected`;
const recallPath = `${base}/lots/${lotId}/recall`;
const notifyPath = `${base}/lots/${lotId}/notifications`;

const swaggerBase = '/api/v1/warehouses/{warehouseId}/trace';
const swaggerPaths = {
  lot: `${swaggerBase}/lots/{id}`,
  parcel: `${swaggerBase}/parcels/{id}`,
  affected: `${swaggerBase}/lots/{id}/affected`,
  recall: `${swaggerBase}/lots/{id}/recall`,
  notify: `${swaggerBase}/lots/{id}/notifications`,
} as const;

/** Synthetic raw contact values that must never appear in schemas or responses. */
const rawPhoneCanary = '0900000123';
const rawNameCanary = 'Nguyen Van Synthetic Recipient';

const authHeaders = {
  authorization: 'Bearer synthetic-c03-contract',
  'x-request-id': 'c03-contract-request',
};

type TracePage = Awaited<ReturnType<LotTraceService['trace']>>;
type AffectedPage = Awaited<ReturnType<LotTraceService['affected']>>;
type RecallResult = Awaited<ReturnType<LotRecallService['recall']>>;
type RecallNoticeResult = Awaited<ReturnType<LotTraceService['notify']>>;

const tracePage: TracePage = {
  items: [
    {
      id: itemId,
      lotId,
      lotCode: 'LOT-C03-001',
      lotStatus: 'NEAR_EXPIRY',
      lotVersion: 3,
      sku: 'SKU-C03-001',
      binCode: 'A-01-02',
      allocatedQty: 5,
      pickedQty: 2,
      returnedQty: 1,
      fulfillmentOrderId: parcelId,
      orderId,
      status: 'PICKED',
      picks: [
        {
          id: pickId,
          qty: 2,
          pickedAt: '2026-11-13T01:02:03.000Z',
          pickerId,
        },
      ],
      shipments: [
        {
          deliveredAt: null,
          id: shipmentId,
          status: 'LABEL_CREATED',
          trackingNumber: null,
        },
      ],
    },
  ],
  nextCursor: null,
};

const affectedPage: AffectedPage = {
  items: [
    {
      id: itemId,
      orderId,
      parcelId,
      name: 'N***',
      phone: '*********123',
      qty: 1,
    },
  ],
  nextCursor: null,
};

const recallResult: RecallResult = {
  id: lotId,
  version: 4,
  status: 'RECALLED',
  releasedQty: 5,
  reallocatedQty: 3,
  recoveryCount: 1,
};

const noticeResult: RecallNoticeResult = {
  queued: 1,
  examined: 1,
  nextCursor: null,
};

function principal(
  role: AuthPrincipal['roles'][number],
  warehouseIds: readonly string[] = [wh],
): AuthPrincipal {
  return {
    userId: opsId,
    tenantId: role.startsWith('SELLER_') ? wh : null,
    actorScope: role.startsWith('SELLER_') ? 'TENANT' : 'PLATFORM',
    roles: [role],
    permissions: [],
    warehouseIds: [...warehouseIds],
    email: 'synthetic@example.test',
    fullName: 'Synthetic Ops',
    phone: null,
    avatarUrl: null,
    sessionId: opsId,
  };
}

const ops = principal('OPS_DISPATCHER');
const manager = principal('WAREHOUSE_MANAGER');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordField(
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const value = record[key];
  if (!isRecord(value)) throw new Error(`Expected object field ${key}`);
  return value;
}

function sortedRequired(schema: SchemaObject): string[] {
  return [...(schema.required ?? [])].sort();
}

function sortedProperties(schema: SchemaObject): string[] {
  return Object.keys(schema.properties ?? {}).sort();
}

describe('P3 lot trace/recall HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  let document: OpenAPIObject;
  const iam = { authenticate: jest.fn() };
  const trace = {
    trace: jest.fn(),
    affected: jest.fn(),
    notify: jest.fn(),
  };
  const recall = { recall: jest.fn() };

  async function request(
    method: 'GET' | 'POST',
    path: string,
    options: {
      headers?: Record<string, string>;
      body?: unknown;
    } = {},
  ): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(options.headers ?? authHeaders),
        ...(options.body === undefined
          ? {}
          : { 'content-type': 'application/json' }),
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    });
  }

  async function jsonBody(
    response: Response,
  ): Promise<Record<string, unknown>> {
    const value: unknown = await response.json();
    if (!isRecord(value)) throw new Error('Expected a JSON object response');
    return value;
  }

  function pathOperation(
    path: string,
    method: 'get' | 'post',
  ): OperationObject {
    const item = document.paths[path];
    if (item === undefined) throw new Error(`Missing OpenAPI path ${path}`);
    const operation = item[method];
    if (operation === undefined)
      throw new Error(`Missing OpenAPI ${method.toUpperCase()} ${path}`);
    return operation;
  }

  function inlineResponseSchema(
    operation: OperationObject,
    status: string,
  ): SchemaObject {
    const response = operation.responses[status];
    if (response === undefined)
      throw new Error(`Missing response ${status} in operation`);
    if ('$ref' in response)
      throw new Error(`Expected inline ${status} response schema`);
    const schema = response.content?.['application/json']?.schema;
    if (schema === undefined) throw new Error(`Missing ${status} JSON schema`);
    if ('$ref' in schema)
      throw new Error(`Expected inline ${status} response object`);
    return schema;
  }

  function inlineProperty(schema: SchemaObject, key: string): SchemaObject {
    const property = schema.properties?.[key];
    if (property === undefined) throw new Error(`Missing property ${key}`);
    if ('$ref' in property)
      throw new Error(`Expected inline schema for property ${key}`);
    return property;
  }

  function propertyRef(schema: SchemaObject, key: string): string {
    const property = schema.properties?.[key];
    if (property === undefined) throw new Error(`Missing property ${key}`);
    if (!('$ref' in property))
      throw new Error(`Expected $ref schema for property ${key}`);
    return property.$ref.replace('#/components/schemas/', '');
  }

  function componentSchema(name: string): SchemaObject {
    const schema = document.components?.schemas?.[name];
    if (schema === undefined) throw new Error(`Missing component ${name}`);
    if ('$ref' in schema)
      throw new Error(`Unexpected $ref for component ${name}`);
    return schema;
  }

  function successDataSchema(operation: OperationObject): SchemaObject {
    const envelope = inlineResponseSchema(operation, '200');
    expect(sortedRequired(envelope)).toEqual(['data', 'meta', 'success']);
    return componentSchema(propertyRef(envelope, 'data'));
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [LotTraceController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: LotTraceService, useValue: trace },
        { provide: LotRecallService, useValue: recall },
        I18nMessageService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    if (address === null || typeof address === 'string')
      throw new Error('Expected a bound TCP test server');
    baseUrl = `http://127.0.0.1:${address.port}`;
    document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('orca').addBearerAuth().build(),
    );
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(ops);
    trace.trace.mockResolvedValue(tracePage);
    trace.affected.mockResolvedValue(affectedPage);
    trace.notify.mockResolvedValue(noticeResult);
    recall.recall.mockResolvedValue(recallResult);
  });

  describe('OpenAPI projection schemas', () => {
    it('keeps the current method/path/status table and does not invent 422', () => {
      const expected = {
        lot: ['200', '400', '401', '403'],
        parcel: ['200', '400', '401', '403'],
        affected: ['200', '400', '401', '403'],
        recall: ['200', '400', '401', '403', '404', '409'],
        notify: ['200', '400', '401', '403', '409'],
      } as const;
      const methods = {
        lot: 'get',
        parcel: 'get',
        affected: 'get',
        recall: 'post',
        notify: 'post',
      } as const;
      for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
        const operation = pathOperation(swaggerPaths[key], methods[key]);
        expect(Object.keys(operation.responses).sort()).toEqual([
          ...expected[key],
        ]);
        expect(operation.responses['422']).toBeUndefined();
        expect(operation.security).toMatchObject([{ bearer: [] }]);
      }
    });

    it('nests the trace page row, picks and shipments instead of object arrays', () => {
      for (const key of ['lot', 'parcel'] as const) {
        const page = successDataSchema(pathOperation(swaggerPaths[key], 'get'));
        expect(page.type).toBe('object');
        expect(sortedRequired(page)).toEqual(['items', 'nextCursor']);
        expect(sortedProperties(page)).toEqual(['items', 'nextCursor']);

        const items = inlineProperty(page, 'items');
        expect(items.type).toBe('array');
        if (items.items === undefined) throw new Error('Missing items schema');
        if (!('$ref' in items.items))
          throw new Error('Trace items must reference a named row schema');
        expect(items.items.$ref).toBe('#/components/schemas/LotTraceRowDto');

        const cursor = inlineProperty(page, 'nextCursor');
        expect(cursor.type).toBe('string');
        expect(cursor.nullable).toBe(true);
      }

      const row = componentSchema('LotTraceRowDto');
      expect(sortedRequired(row)).toEqual(
        [
          'allocatedQty',
          'binCode',
          'fulfillmentOrderId',
          'id',
          'lotCode',
          'lotId',
          'lotStatus',
          'lotVersion',
          'orderId',
          'pickedQty',
          'picks',
          'returnedQty',
          'shipments',
          'sku',
          'status',
        ].sort(),
      );
      expect(sortedProperties(row)).toEqual(sortedRequired(row));
      expect([...(inlineProperty(row, 'lotStatus').enum ?? [])].sort()).toEqual(
        Object.values(LotStatus).sort(),
      );
      expect([...(inlineProperty(row, 'status').enum ?? [])].sort()).toEqual(
        Object.values(FulfillmentOrderStatus).sort(),
      );

      const pick = componentSchema('LotTracePickDto');
      expect(sortedRequired(pick)).toEqual(
        ['id', 'pickedAt', 'pickerId', 'qty'].sort(),
      );
      expect(inlineProperty(pick, 'pickedAt').format).toBe('date-time');

      const shipment = componentSchema('LotTraceShipmentDto');
      expect(sortedRequired(shipment)).toEqual(
        ['deliveredAt', 'id', 'status', 'trackingNumber'].sort(),
      );
      expect(inlineProperty(shipment, 'deliveredAt').nullable).toBe(true);
      expect(inlineProperty(shipment, 'deliveredAt').format).toBe('date-time');
      expect(inlineProperty(shipment, 'trackingNumber').nullable).toBe(true);
      expect(inlineProperty(shipment, 'status').type).toBe('string');
    });

    it('documents the affected page with the masked contact projection only', () => {
      const page = successDataSchema(
        pathOperation(swaggerPaths.affected, 'get'),
      );
      expect(sortedRequired(page)).toEqual(['items', 'nextCursor']);

      const items = inlineProperty(page, 'items');
      if (items.items === undefined) throw new Error('Missing items schema');
      if (!('$ref' in items.items))
        throw new Error('Affected items must reference a named row schema');
      expect(items.items.$ref).toBe('#/components/schemas/AffectedTraceRowDto');

      const row = componentSchema('AffectedTraceRowDto');
      const expectedKeys = [
        'id',
        'orderId',
        'parcelId',
        'name',
        'phone',
        'qty',
      ];
      expect(sortedRequired(row)).toEqual([...expectedKeys].sort());
      expect(sortedProperties(row)).toEqual([...expectedKeys].sort());
      expect(inlineProperty(row, 'parcelId').description).toContain(
        'Fulfillment-order reference',
      );
      expect(inlineProperty(row, 'name').description).toContain('masked');
      expect(inlineProperty(row, 'phone').description).toContain('masked');

      const serialized = JSON.stringify(document);
      for (const forbidden of [
        'recipientName',
        'recipientPhone',
        'recipientEmail',
        'recipientAddress',
        'pickupAddress',
        'contactEmail',
        rawPhoneCanary,
        rawNameCanary,
      ])
        expect(serialized).not.toContain(forbidden);
    });

    it('documents recall and notification results with required counters', () => {
      const recallData = successDataSchema(
        pathOperation(swaggerPaths.recall, 'post'),
      );
      expect(sortedRequired(recallData)).toEqual(
        [
          'id',
          'reallocatedQty',
          'recoveryCount',
          'releasedQty',
          'status',
          'version',
        ].sort(),
      );
      expect(sortedProperties(recallData)).toEqual(sortedRequired(recallData));

      const noticeData = successDataSchema(
        pathOperation(swaggerPaths.notify, 'post'),
      );
      expect(sortedRequired(noticeData)).toEqual(
        ['examined', 'nextCursor', 'queued'].sort(),
      );
      expect(inlineProperty(noticeData, 'nextCursor').nullable).toBe(true);
      expect(inlineProperty(noticeData, 'nextCursor').type).toBe('string');
    });

    it('reuses the standard error envelope for every declared error status', () => {
      const declared = {
        lot: ['400', '401', '403'],
        parcel: ['400', '401', '403'],
        affected: ['400', '401', '403'],
        recall: ['400', '401', '403', '404', '409'],
        notify: ['400', '401', '403', '409'],
      } as const;
      const methods = {
        lot: 'get',
        parcel: 'get',
        affected: 'get',
        recall: 'post',
        notify: 'post',
      } as const;
      for (const key of Object.keys(declared) as (keyof typeof declared)[]) {
        const operation = pathOperation(swaggerPaths[key], methods[key]);
        for (const status of declared[key]) {
          const envelope = inlineResponseSchema(operation, status);
          expect(sortedRequired(envelope)).toEqual([
            'error',
            'meta',
            'success',
          ]);
          expect(inlineProperty(envelope, 'success').enum).toEqual([false]);
          const error = inlineProperty(envelope, 'error');
          expect(sortedRequired(error)).toEqual([
            'code',
            'message',
            'statusCode',
          ]);
          expect(inlineProperty(error, 'statusCode').type).toBe('integer');
          expect(sortedRequired(inlineProperty(envelope, 'meta'))).toEqual([
            'path',
            'requestId',
            'timestamp',
          ]);
        }
      }
    });
  });

  describe('runtime envelopes, validation and errors', () => {
    it('returns the lot trace page in the success envelope with ISO dates', async () => {
      const response = await request('GET', lotPath);
      const body = await jsonBody(response);

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: {
          items: [
            {
              id: itemId,
              lotId,
              lotCode: 'LOT-C03-001',
              lotStatus: 'NEAR_EXPIRY',
              status: 'PICKED',
              picks: [
                {
                  id: pickId,
                  qty: 2,
                  pickedAt: '2026-11-13T01:02:03.000Z',
                  pickerId,
                },
              ],
              shipments: [
                {
                  deliveredAt: null,
                  id: shipmentId,
                  status: 'LABEL_CREATED',
                  trackingNumber: null,
                },
              ],
            },
          ],
          nextCursor: null,
        },
        meta: {
          path: lotPath,
          requestId: 'c03-contract-request',
          timestamp: expect.any(String),
        },
      });
      expect(trace.trace).toHaveBeenCalledWith(
        'lot',
        lotId,
        {
          actorScope: 'PLATFORM',
          platformUserId: opsId,
          action: 'trace.read',
          warehouseId: wh,
        },
        undefined,
      );
    });

    it('returns the parcel trace page and forwards the opaque cursor', async () => {
      trace.trace.mockResolvedValue({ ...tracePage, nextCursor });
      const cursor = '00000000-0000-4000-8000-000000000019';
      const response = await request('GET', `${parcelPath}?cursor=${cursor}`);
      const body = await jsonBody(response);

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: { items: [{ lotId }], nextCursor },
      });
      expect(trace.trace).toHaveBeenCalledWith(
        'parcel',
        parcelId,
        expect.objectContaining({ action: 'trace.read', warehouseId: wh }),
        cursor,
      );
    });

    it('returns the affected page without any raw contact field', async () => {
      const response = await request('GET', affectedPath);
      const body = await jsonBody(response);

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: { items: [affectedPage.items[0]], nextCursor: null },
      });
      const data = recordField(body, 'data');
      const items = data['items'];
      if (!Array.isArray(items)) throw new Error('Expected affected items');
      const first: unknown = items[0];
      if (!isRecord(first)) throw new Error('Expected an affected row object');
      expect(Object.keys(first).sort()).toEqual(
        ['id', 'orderId', 'parcelId', 'name', 'phone', 'qty'].sort(),
      );
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain(rawPhoneCanary);
      expect(serialized).not.toContain(rawNameCanary);
      expect(trace.affected).toHaveBeenCalledWith(
        lotId,
        expect.objectContaining({ action: 'trace.read', warehouseId: wh }),
        undefined,
      );
    });

    it('returns the recall result with the recall context and no fabricated fields', async () => {
      const command = {
        operationId,
        expectedVersion: 3,
        reason: 'Synthetic contamination recall',
      };
      const response = await request('POST', recallPath, { body: command });
      const body = await jsonBody(response);

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: recallResult,
        meta: { path: recallPath },
      });
      expect(recall.recall).toHaveBeenCalledWith(
        lotId,
        expect.objectContaining(command),
        {
          actorScope: 'PLATFORM',
          platformUserId: opsId,
          action: 'recall.update',
          warehouseId: wh,
        },
      );
    });

    it('returns the notification result for the bounded recall page', async () => {
      const command = {
        operationId,
        expectedVersion: 3,
        cursor: nextCursor,
      };
      const response = await request('POST', notifyPath, { body: command });
      const body = await jsonBody(response);

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: { queued: 1, examined: 1, nextCursor: null },
      });
      expect(trace.notify).toHaveBeenCalledWith(
        lotId,
        expect.objectContaining(command),
        expect.objectContaining({ action: 'recall.update', warehouseId: wh }),
      );
    });

    it('rejects invalid uuid, cursor, unknown filter and body fields with 400', async () => {
      const cases: {
        readonly label: string;
        readonly method: 'GET' | 'POST';
        readonly path: string;
        readonly body?: unknown;
      }[] = [
        {
          label: 'lot id',
          method: 'GET',
          path: `${base}/lots/not-a-uuid`,
        },
        {
          label: 'parcel id',
          method: 'GET',
          path: `${base}/parcels/not-a-uuid`,
        },
        {
          label: 'affected lot id',
          method: 'GET',
          path: `${base}/lots/not-a-uuid/affected`,
        },
        {
          label: 'notification cursor',
          method: 'POST',
          path: notifyPath,
          body: {
            operationId,
            expectedVersion: 3,
            cursor: 'not-a-uuid',
          },
        },
        {
          label: 'cursor',
          method: 'GET',
          path: `${lotPath}?cursor=not-a-uuid`,
        },
        {
          label: 'unknown tenant filter',
          method: 'GET',
          path: `${lotPath}?tenantId=${lotId}`,
        },
        {
          label: 'recall command',
          method: 'POST',
          path: recallPath,
          body: { operationId: 'not-a-uuid', expectedVersion: 1, reason: 'x' },
        },
        {
          label: 'recall client tenant scope',
          method: 'POST',
          path: recallPath,
          body: {
            operationId,
            expectedVersion: 3,
            reason: 'Synthetic contamination recall',
            tenantId: lotId,
          },
        },
        {
          label: 'notification expected version',
          method: 'POST',
          path: notifyPath,
          body: { operationId, expectedVersion: 0 },
        },
      ];
      for (const testCase of cases) {
        const response = await request(testCase.method, testCase.path, {
          ...(testCase.body === undefined ? {} : { body: testCase.body }),
        });
        const body = await jsonBody(response);
        expect(response.status).toBe(400);
        expect(body).toMatchObject({
          success: false,
          error: {
            code: 'VALIDATION.INVALID_REQUEST',
            statusCode: 400,
          },
          meta: { path: testCase.path },
        });
      }
      expect(trace.trace).not.toHaveBeenCalled();
      expect(trace.affected).not.toHaveBeenCalled();
      expect(trace.notify).not.toHaveBeenCalled();
      expect(recall.recall).not.toHaveBeenCalled();
    });

    it('denies a malformed warehouse scope at the guard before path validation', async () => {
      const malformedPath = `/api/v1/warehouses/not-a-uuid/trace/lots/${lotId}`;
      const response = await request('GET', malformedPath);
      const body = await jsonBody(response);

      expect(response.status).toBe(403);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
        meta: { path: malformedPath },
      });
      expect(trace.trace).not.toHaveBeenCalled();
    });

    it('rejects an unauthenticated request with AUTH.UNAUTHENTICATED 401', async () => {
      const response = await request('GET', lotPath, {
        headers: { 'x-request-id': 'c03-contract-request' },
      });
      const body = await jsonBody(response);

      expect(response.status).toBe(401);
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.UNAUTHENTICATED', statusCode: 401 },
        meta: { path: lotPath },
      });
      expect(trace.trace).not.toHaveBeenCalled();
    });

    it('keeps the existing role matrix and warehouse assignment gate', async () => {
      iam.authenticate.mockResolvedValueOnce(manager);
      const parcelResponse = await request('GET', parcelPath);
      expect(parcelResponse.status).toBe(200);
      trace.trace.mockClear();

      iam.authenticate.mockResolvedValueOnce(manager);
      const deniedLot = await request('GET', lotPath);
      expect(deniedLot.status).toBe(403);
      expect(await jsonBody(deniedLot)).toMatchObject({
        success: false,
        error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
      });

      iam.authenticate.mockResolvedValueOnce(manager);
      const deniedRecall = await request('POST', recallPath, {
        body: {
          operationId,
          expectedVersion: 3,
          reason: 'Synthetic contamination recall',
        },
      });
      expect(deniedRecall.status).toBe(403);

      iam.authenticate.mockResolvedValueOnce(principal('OPS_DISPATCHER', []));
      const revokedWarehouse = await request('GET', lotPath);
      expect(revokedWarehouse.status).toBe(403);
      expect(await jsonBody(revokedWarehouse)).toMatchObject({
        success: false,
        error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
      });
      expect(trace.trace).not.toHaveBeenCalled();
      expect(recall.recall).not.toHaveBeenCalled();
    });

    it('maps scoped service denials to INVENTORY.FORBIDDEN without leaking internals', async () => {
      trace.trace.mockRejectedValue(
        new ApplicationError({
          category: 'AUTHORIZATION',
          code: 'INVENTORY.FORBIDDEN',
          message: 'Scoped trace authority required.',
        }),
      );
      const response = await request('GET', lotPath);
      const body = await jsonBody(response);

      expect(response.status).toBe(403);
      expect(body).toMatchObject({
        success: false,
        error: {
          code: 'INVENTORY.FORBIDDEN',
          statusCode: 403,
          message: 'Scoped trace authority required.',
        },
      });
      expect(JSON.stringify(body)).not.toMatch(/Prisma|stack|synthetic-c03/);
    });

    it('maps recall NOT_FOUND and state/idempotency conflicts to 404/409', async () => {
      recall.recall.mockRejectedValueOnce(
        new ApplicationError({
          category: 'NOT_FOUND',
          code: 'INVENTORY.NOT_FOUND',
          message: 'Lot unavailable.',
        }),
      );
      const missing = await request('POST', recallPath, {
        body: {
          operationId,
          expectedVersion: 3,
          reason: 'Synthetic contamination recall',
        },
      });
      expect(missing.status).toBe(404);
      expect(await jsonBody(missing)).toMatchObject({
        success: false,
        error: { code: 'INVENTORY.NOT_FOUND', statusCode: 404 },
      });

      recall.recall.mockRejectedValueOnce(
        new ApplicationError({
          category: 'CONFLICT',
          code: 'INVENTORY.INVALID_STATE',
          message: 'Lot is already recalled; inspect its recovery exceptions.',
        }),
      );
      const conflict = await request('POST', recallPath, {
        body: {
          operationId,
          expectedVersion: 3,
          reason: 'Synthetic contamination recall',
        },
      });
      expect(conflict.status).toBe(409);
      expect(await jsonBody(conflict)).toMatchObject({
        success: false,
        error: { code: 'INVENTORY.INVALID_STATE', statusCode: 409 },
      });

      trace.notify.mockRejectedValueOnce(
        new ApplicationError({
          category: 'CONFLICT',
          code: 'INVENTORY.STALE_VERSION',
          message: 'Reload the current workflow before continuing.',
        }),
      );
      const stale = await request('POST', notifyPath, {
        body: { operationId, expectedVersion: 3 },
      });
      expect(stale.status).toBe(409);
      expect(await jsonBody(stale)).toMatchObject({
        success: false,
        error: { code: 'INVENTORY.STALE_VERSION', statusCode: 409 },
      });
    });
  });
});
