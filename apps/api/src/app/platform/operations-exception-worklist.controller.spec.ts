import 'reflect-metadata';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import {
  AuthGuard,
  IamService,
  type AuthPrincipal,
  type OrcaRole,
} from '@orca/iam';
import { OperationsExceptionWorklistService } from '@orca/platform';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { OperationsExceptionWorklistController } from './operations-exception-worklist.controller';

describe('OperationsExceptionWorklistController HTTP & OpenAPI contract', () => {
  let app: INestApplication;
  let url: string;
  const hashExceptionId = '11111111-2222-c333-e444-555555555555';
  const warehouseId = '00000000-0000-4000-8000-000000000004';
  const otherWarehouseId = '00000000-0000-4000-8000-000000000005';

  const makeActor = (
    overrides: Partial<AuthPrincipal> = {},
  ): AuthPrincipal => ({
    userId: '00000000-0000-4000-8000-000000000002',
    sessionId: '00000000-0000-4000-8000-000000000003',
    tenantId: null,
    actorScope: 'PLATFORM',
    roles: ['WAREHOUSE_MANAGER'],
    warehouseIds: [warehouseId],
    permissions: [],
    email: 'test@example.test',
    fullName: 'Test Operator',
    phone: null,
    avatarUrl: null,
    ...overrides,
  });

  const sampleResponse = {
    items: [],
    nextCursor: null,
    counts: { all: 0, mine: 0, unassigned: 0 },
    warehouses: [{ id: warehouseId, code: 'WH-HN', name: 'Kho Hà Nội' }],
    collection: {
      status: 'AVAILABLE',
      queuesScanned: 3,
      checkedAt: '2026-12-02T07:05:00.000Z',
      lastSuccessAt: '2026-12-02T07:05:00.000Z',
    },
    focusedItem: null,
  };

  const iam = { authenticate: jest.fn() };
  const service = {
    list: jest.fn().mockResolvedValue(sampleResponse),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [OperationsExceptionWorklistController],
      providers: [
        { provide: OperationsExceptionWorklistService, useValue: service },
        { provide: IamService, useValue: iam },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        I18nMessageService,
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        forbidNonWhitelisted: true,
        transform: true,
        whitelist: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  afterAll(async () => app?.close());

  beforeEach(() => {
    jest.clearAllMocks();
    iam.authenticate.mockResolvedValue(makeActor());
    service.list.mockResolvedValue(sampleResponse);
  });

  function request(query = '', auth = true) {
    return fetch(`${url}/v1/operations/exception-worklist${query}`, {
      headers: auth ? { authorization: 'Bearer synthetic-token' } : {},
    });
  }

  it('returns the standard API success envelope for allowed readers and accepts hash-derived UUIDs', async () => {
    const res = await request(
      `?state=ACTIVE&ownership=UNASSIGNED&warehouseId=${warehouseId}&highlight=${hashExceptionId}&limit=25`,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body['success']).toBe(true);
    expect(body['data']).toEqual(sampleResponse);
    expect(body['meta']).toMatchObject({
      path: expect.stringContaining('/v1/operations/exception-worklist'),
      timestamp: expect.any(String),
      requestId: expect.any(String),
    });
    expect(service.list).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'exception.read',
        warehouseId,
      }),
      expect.objectContaining({
        state: 'ACTIVE',
        ownership: 'UNASSIGNED',
        warehouseId,
        highlight: hashExceptionId,
        limit: 25,
      }),
    );
  });

  it('rejects unauthenticated requests with 401 envelope', async () => {
    const res = await request('', false);
    expect(res.status).toBe(401);
    const body = (await res.json()) as {
      success: boolean;
      error: { code: string; statusCode: number };
    };
    expect(body.success).toBe(false);
    expect(body.error.statusCode).toBe(401);
    expect(body.error.code).toBe('AUTH.UNAUTHENTICATED');
    expect(service.list).not.toHaveBeenCalled();
  });

  it.each<[OrcaRole, number]>([
    ['ORCA_ADMIN', 200],
    ['OPS_DISPATCHER', 200],
    ['WAREHOUSE_MANAGER', 200],
    ['WAREHOUSE_STAFF', 403],
    ['ORCA_ACCOUNTANT', 403],
    ['SELLER_OWNER', 403],
    ['SELLER_STAFF', 403],
  ])('enforces role gate for %s -> %i', async (role, expectedStatus) => {
    const isTenant = role.startsWith('SELLER_');
    iam.authenticate.mockResolvedValue(
      makeActor({
        actorScope: isTenant ? 'TENANT' : 'PLATFORM',
        tenantId: isTenant ? '00000000-0000-4000-8000-000000000099' : null,
        roles: [role],
        warehouseIds: isTenant ? [] : [warehouseId],
      }),
    );

    const res = await request();
    expect(res.status).toBe(expectedStatus);
    if (expectedStatus === 403) {
      expect(service.list).not.toHaveBeenCalled();
    }
  });

  it('permits same-scope multi-role platform principals and denies mixed-scope or unassigned warehouse queries', async () => {
    iam.authenticate.mockResolvedValue(
      makeActor({ roles: ['WAREHOUSE_MANAGER', 'OPS_DISPATCHER'] }),
    );
    expect((await request()).status).toBe(200);

    iam.authenticate.mockResolvedValue(
      makeActor({ roles: ['OPS_DISPATCHER', 'SELLER_OWNER'] }),
    );
    expect((await request()).status).toBe(403);

    iam.authenticate.mockResolvedValue(
      makeActor({ roles: ['OPS_DISPATCHER'], warehouseIds: [warehouseId] }),
    );
    expect((await request(`?warehouseId=${otherWarehouseId}`)).status).toBe(
      403,
    );

    iam.authenticate.mockResolvedValue(
      makeActor({ roles: ['WAREHOUSE_MANAGER'], warehouseIds: [] }),
    );
    expect((await request()).status).toBe(403);
    expect(service.list).toHaveBeenCalledTimes(1);
  });

  it('returns 400 validation envelope on invalid enums, out-of-range limit, or unknown query parameters', async () => {
    for (const badQuery of [
      '?state=INVALID',
      '?ownership=EVERYONE',
      '?source=UNKNOWN',
      '?limit=51',
      '?limit=0',
      '?highlight=not-a-uuid',
      '?unknownField=1',
    ]) {
      const res = await request(badQuery);
      expect(res.status).toBe(400);
      const body = (await res.json()) as {
        success: boolean;
        error: { statusCode: number };
      };
      expect(body.success).toBe(false);
      expect(body.error.statusCode).toBe(400);
    }

    // Non-admin fails warehouse scope guard (403) before pipe on unknown warehouseId; Admin reaches ValidationPipe (400).
    expect((await request('?warehouseId=not-a-uuid')).status).toBe(403);
    iam.authenticate.mockResolvedValue(makeActor({ roles: ['ORCA_ADMIN'] }));
    expect((await request('?warehouseId=not-a-uuid')).status).toBe(400);

    expect(service.list).not.toHaveBeenCalled();
  });

  it('documents GET /v1/operations/exception-worklist and ExceptionWorklistDto in OpenAPI', () => {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('Test').setVersion('1.0').build(),
    );
    const path = doc.paths['/v1/operations/exception-worklist'];
    expect(path?.get).toBeDefined();
    expect(
      path?.get?.parameters?.map((param) =>
        'name' in param ? param.name : undefined,
      ),
    ).toEqual(
      expect.arrayContaining([
        'state',
        'ownership',
        'warehouseId',
        'source',
        'type',
        'reason',
        'highlight',
        'limit',
        'cursor',
      ]),
    );
    expect(doc.components?.schemas?.['ExceptionWorklistDto']).toBeDefined();
    expect(doc.components?.schemas?.['ExceptionWorklistItemDto']).toBeDefined();
  });
});
