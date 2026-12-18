import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import {
  AuthGuard,
  IamService,
  type AuthPrincipal,
  type OrcaRole,
} from '@orca/iam';
import {
  ReportQueryService,
  ReportLogService,
  ReportHealthService,
} from '@orca/platform';
import { ApplicationError } from '@orca/shared';
import { ReportsController } from './reports.controller';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';

const id = '00000000-0000-4000-8000-000000000001';
function actor(role: OrcaRole): AuthPrincipal {
  const seller = role === 'SELLER_OWNER' || role === 'SELLER_STAFF';
  return {
    userId: id,
    tenantId: seller ? id : null,
    actorScope: seller ? 'TENANT' : 'PLATFORM',
    roles: [role],
    warehouseIds: [id],
    permissions: [],
    sessionId: id,
    email: 'synthetic@example.test',
    fullName: 'Synthetic actor',
    phone: null,
    avatarUrl: null,
  };
}
describe('SS-1029 HTTP authorization, contracts and safe failures', () => {
  let app: INestApplication, base: string;
  const iam = { authenticate: jest.fn() },
    reports = { view: jest.fn(), options: jest.fn() },
    logs = { audit: jest.fn(), technical: jest.fn() },
    health = { read: jest.fn() };
  const get = (path: string) =>
    fetch(base + path, { headers: { authorization: 'Bearer synthetic-only' } });
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ReportsController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: ReportQueryService, useValue: reports },
        { provide: ReportLogService, useValue: logs },
        { provide: ReportHealthService, useValue: health },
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
    SwaggerModule.setup(
      'docs',
      app,
      SwaggerModule.createDocument(
        app,
        new DocumentBuilder().setTitle('Reports').setVersion('1').build(),
      ),
    );
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(async () => app?.close());
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(actor('SELLER_OWNER'));
    reports.view.mockResolvedValue({
      schemaVersion: 1,
      kind: 'seller',
      sections: [],
    });
    logs.audit.mockResolvedValue({
      items: [],
      pagination: { limit: 50, hasNext: false, nextCursor: null },
    });
  });
  it.each([
    'SELLER_STAFF',
    'SELLER_OWNER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'OPS_DISPATCHER',
    'ORCA_ACCOUNTANT',
  ] as OrcaRole[])('denies Admin audit to %s', async (role) => {
    iam.authenticate.mockResolvedValue(actor(role));
    expect((await get('/v1/reports/audit')).status).toBe(403);
    expect(logs.audit).not.toHaveBeenCalled();
  });
  it('returns the separate carrier preview for Admin without accepting an environment override', async () => {
    iam.authenticate.mockResolvedValue(actor('ORCA_ADMIN'));
    const data = {
      schemaVersion: 1,
      kind: 'carriers',
      sections: [
        { id: 'carriers', metrics: [], groups: [], status: 'AVAILABLE' },
      ],
      sandboxPreview: {
        id: 'carriers',
        status: 'AVAILABLE',
        metrics: [
          {
            key: 'parcels',
            value: '21',
            unit: 'count',
            basis: 'active_confirmed_outbound_booking_cohort',
          },
        ],
        groups: [],
      },
    };
    reports.view.mockResolvedValue(data);
    const response = await get('/v1/reports/carriers');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data });
    expect((await get('/v1/reports/carriers?environment=SANDBOX')).status).toBe(
      400,
    );
    expect(reports.view).toHaveBeenCalledTimes(1);
  });
  it('rejects a client-supplied seller override', async () => {
    expect((await get(`/v1/reports/seller?tenantId=${id}`)).status).toBe(400);
    expect(reports.view).not.toHaveBeenCalled();
  });
  it('denies a forged warehouse filter before calling the reporting service', async () => {
    iam.authenticate.mockResolvedValue(actor('WAREHOUSE_MANAGER'));
    expect(
      (
        await get(
          '/v1/reports/warehouse?warehouseId=00000000-0000-4000-8000-000000000002',
        )
      ).status,
    ).toBe(403);
    expect(reports.view).not.toHaveBeenCalled();
  });
  it('denies financial reports to Seller Staff and Ops', async () => {
    for (const role of ['SELLER_STAFF', 'OPS_DISPATCHER'] as const) {
      iam.authenticate.mockResolvedValue(actor(role));
      expect((await get('/v1/reports/finance')).status).toBe(403);
    }
  });
  it('returns uniform paginated audit data for Admin', async () => {
    iam.authenticate.mockResolvedValue(actor('ORCA_ADMIN'));
    const response = await get('/v1/reports/audit?limit=10');
    const json = await response.json();
    expect(response.status).toBe(200);
    expect(json).toMatchObject({
      success: true,
      data: [],
      meta: { pagination: { limit: 50, hasNext: false, nextCursor: null } },
    });
  });
  it('bounds pagination and rejects malformed cursors', async () => {
    iam.authenticate.mockResolvedValue(actor('ORCA_ADMIN'));
    expect((await get('/v1/reports/audit?limit=1000')).status).toBe(400);
    expect((await get('/v1/reports/audit?cursor=malformed')).status).toBe(400);
  });
  it('does not expose driver causes when a log source is unavailable', async () => {
    iam.authenticate.mockResolvedValue(actor('ORCA_ADMIN'));
    logs.audit.mockRejectedValue(
      new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'PLATFORM.REPORT_LOGS_UNAVAILABLE',
        message: 'Audit unavailable.',
        cause: new Error(
          'mongodb://private-user:private-password@internal-host',
        ),
      }),
    );
    const response = await get('/v1/reports/audit');
    expect(response.status).toBe(503);
    expect(await response.text()).not.toMatch(
      /private-user|private-password|internal-host|cause|stack/,
    );
  });
  it('documents all report endpoints as read-only with pagination only on log DTOs', async () => {
    const response = await fetch(base + '/docs-json');
    expect(response.status).toBe(200);
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('Reports').setVersion('1').build(),
    );
    expect(document.paths['/v1/reports/audit']?.get).toBeDefined();
    expect(document.paths['/v1/reports/finance']?.post).toBeUndefined();
    expect(
      document.paths['/v1/reports/seller']?.get?.parameters?.map((row) =>
        'name' in row ? row.name : '',
      ),
    ).not.toContain('tenantId');
  });
});
