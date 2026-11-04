import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  AuthGuard,
  IamService,
  PlatformStaffService,
  type AuthPrincipal,
} from '@orca/iam';
import { InventoryWorkflowService } from '@orca/inventory';
import { WebhookReportService } from '@orca/platform';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { InventoryWorkflowController } from './inventory-workflow.controller';
import { WebhookReportsController } from '../platform/webhook-reports.controller';
const id = '00000000-0000-4000-8000-000000000001',
  wh = '00000000-0000-4000-8000-000000000002';
const headers = {
  authorization: 'Bearer synthetic-sprint5-http',
  'content-type': 'application/json',
};
const principal = (role: AuthPrincipal['roles'][number]): AuthPrincipal => ({
  userId: id,
  tenantId: role.startsWith('SELLER_') ? id : null,
  actorScope: role.startsWith('SELLER_') ? 'TENANT' : 'PLATFORM',
  roles: [role],
  permissions: [],
  email: 'synthetic@example.test',
  fullName: 'Synthetic',
  phone: null,
  avatarUrl: null,
  sessionId: id,
  warehouseIds: [wh],
});
describe('Sprint5 workflow/report HTTP role and validation boundary', () => {
  let app: INestApplication, url: string;
  const iam = { authenticate: jest.fn() };
  const workflows = {
    counts: jest.fn(),
    countOptions: jest.fn(),
    createCount: jest.fn(),
    assignCount: jest.fn(),
    observe: jest.fn(),
    reviewCount: jest.fn(),
    postCount: jest.fn(),
    requestDisposal: jest.fn(),
    reviewDisposal: jest.fn(),
    revokeDisposal: jest.fn(),
    executeDisposal: jest.fn(),
    requestPutback: jest.fn(),
    retargetPutback: jest.fn(),
    confirmPutback: jest.fn(),
    putbackOptions: jest.fn(),
  };
  const reports = { summary: jest.fn(), list: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InventoryWorkflowController, WebhookReportsController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: InventoryWorkflowService, useValue: workflows },
        { provide: WebhookReportService, useValue: reports },
        {
          provide: PlatformStaffService,
          useValue: { putawayOptions: async () => [] },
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
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    for (const mock of Object.values(workflows))
      mock.mockResolvedValue({ id, version: 2, status: 'APPROVED' });
    workflows.counts.mockResolvedValue({ items: [], nextCursor: null });
    reports.summary.mockResolvedValue({ total: '0' });
    reports.list.mockResolvedValue({
      items: [],
      pagination: { limit: 50, hasNext: false, nextCursor: null },
    });
  });
  const path = `/warehouses/${wh}/inventory-workflows`;
  const command = { operationId: id, expectedVersion: 1 };
  const review = {
    ...command,
    decision: 'APPROVE',
    reason: 'Verified physical evidence',
  };
  const post = (route: string, body: unknown) =>
    fetch(`${url}${path}/${route}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  it('binds count reads to the authenticated Staff and warehouse', async () => {
    expect((await fetch(`${url}${path}/counts`, { headers })).status).toBe(200);
    expect(workflows.counts).toHaveBeenCalledWith(
      {
        actorScope: 'PLATFORM',
        platformUserId: id,
        warehouseId: wh,
        action: 'count_internal.read',
      },
      undefined,
    );
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'OPS_DISPATCHER',
    'ORCA_ADMIN',
  ] as const)('denies count access to %s', async (role) => {
    iam.authenticate.mockResolvedValue(principal(role));
    expect((await fetch(`${url}${path}/counts`, { headers })).status).toBe(403);
    expect(workflows.counts).not.toHaveBeenCalled();
  });
  it('keeps Manager review and Manager posting while Staff can neither (UC-59)', async () => {
    expect((await post(`counts/${id}/review`, review)).status).toBe(403);
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_MANAGER'));
    expect((await post(`counts/${id}/review`, review)).status).toBe(200);
    expect((await post(`counts/${id}/post`, command)).status).toBe(200);
    expect(workflows.postCount).toHaveBeenCalledWith(
      id,
      command,
      expect.objectContaining({ action: 'count_adjustment.create' }),
    );
    // Staff may observe but never post a count adjustment.
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    expect((await post(`counts/${id}/post`, command)).status).toBe(403);
    expect(workflows.postCount).toHaveBeenCalledTimes(1);
  });
  it('binds count plan creation to the Manager with the narrow create action', async () => {
    workflows.createCount.mockResolvedValue({
      id,
      version: 1,
      status: 'PLANNED',
      lineCount: 2,
    });
    const plan = {
      operationId: id,
      binIds: [id],
      assigneeId: id,
      reason: 'Scheduled periodic count',
    };
    expect((await post('counts', plan)).status).toBe(403);
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_MANAGER'));
    expect((await post('counts', plan)).status).toBe(201);
    expect(workflows.createCount).toHaveBeenCalledWith(
      expect.objectContaining({ binIds: [id] }),
      expect.objectContaining({ action: 'count_internal.create' }),
    );
    // The "at least one bounded filter" rule is a service rule (integration test covers it);
    // the transport rejects malformed references and an unbounded reason.
    for (const invalid of [
      { ...plan, binIds: ['bad'] },
      { ...plan, reason: 'no' },
      { ...plan, skuCodes: Array.from({ length: 101 }, () => 'SKU') },
    ])
      expect((await post('counts', invalid)).status).toBe(400);
    expect(workflows.createCount).toHaveBeenCalledTimes(1);
  });
  it.each([
    { ...command, tenantId: id },
    { ...command, expectedVersion: 0 },
    { ...command, operationId: 'bad' },
    { ...command, expectedVersion: '1' },
  ])('rejects invalid or injected count commands %j', async (input) => {
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_MANAGER'));
    expect((await post(`counts/${id}/post`, input)).status).toBe(400);
    expect(workflows.postCount).not.toHaveBeenCalled();
  });
  it('requires bounded private image evidence and nonnegative observation', async () => {
    const body = {
      ...command,
      lineId: id,
      binScan: 'A-01-01',
      skuScan: 'SKU-1',
      lotScan: 'LOT-1',
      observedQty: 2,
      evidence: {
        contentType: 'image/png',
        fileSizeBytes: 64,
        sha256: 'a'.repeat(64),
      },
    };
    expect((await post(`counts/${id}/observation`, body)).status).toBe(200);
    for (const invalid of [
      { ...body, observedQty: -1 },
      // UC-58: the scanned label is required, never optional.
      { ...body, skuScan: undefined },
      { ...body, binScan: '' },
      { ...body, evidence: { ...body.evidence, contentType: 'image/svg+xml' } },
      { ...body, evidence: { ...body.evidence, fileSizeBytes: 5242881 } },
    ])
      expect((await post(`counts/${id}/observation`, invalid)).status).toBe(
        400,
      );
  });
  it('Owner creates explicit authorization, Manager reviews and Staff executes only their endpoint', async () => {
    const body = {
      operationId: id,
      stockId: id,
      qty: 2,
      reason: 'Owner authorizes lot disposal',
      authorizationMode: 'CONSENT',
    };
    expect((await post('disposals', body)).status).toBe(403);
    iam.authenticate.mockResolvedValue(principal('SELLER_OWNER'));
    expect((await post('disposals', body)).status).toBe(201);
    expect(workflows.requestDisposal).toHaveBeenCalledWith(body, {
      actorScope: 'TENANT',
      sellerUserId: id,
      tenantId: id,
      warehouseId: wh,
      action: 'disposition.create',
    });
    expect((await post(`disposals/${id}/revoke`, command)).status).toBe(200);
    expect((await post(`disposals/${id}/review`, review)).status).toBe(403);
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_MANAGER'));
    expect((await post(`disposals/${id}/review`, review)).status).toBe(200);
    const execution = {
      ...command,
      binScan: 'B1',
      skuScan: 'SKU',
      lotScan: 'LOT',
      evidence: {
        contentType: 'image/png',
        fileSizeBytes: 64,
        sha256: 'a'.repeat(64),
      },
    };
    expect((await post(`disposals/${id}/execute`, execution)).status).toBe(403);
    iam.authenticate.mockResolvedValue(principal('WAREHOUSE_STAFF'));
    expect((await post(`disposals/${id}/execute`, execution)).status).toBe(200);
  });
  it('rejects foreign warehouse even with a valid current Staff role', async () => {
    iam.authenticate.mockResolvedValue({
      ...principal('WAREHOUSE_STAFF'),
      warehouseIds: [],
    });
    expect((await post(`counts/${id}/post`, command)).status).toBe(403);
  });
  it.each(['ORCA_ADMIN', 'OPS_DISPATCHER'] as const)(
    '%s reads validated webhook metadata',
    async (role) => {
      iam.authenticate.mockResolvedValue(principal(role));
      expect(
        (
          await fetch(`${url}/reports/webhooks?status=FAILED&limit=10`, {
            headers,
          })
        ).status,
      ).toBe(200);
      expect(reports.list).toHaveBeenCalledWith(
        expect.objectContaining({
          actorScope: 'PLATFORM',
          platformUserId: id,
          action: 'report_health.read',
        }),
        expect.objectContaining({ status: 'FAILED', limit: 10 }),
      );
    },
  );
  it.each([
    'SELLER_OWNER',
    'WAREHOUSE_STAFF',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
  ] as const)('denies webhook report for %s', async (role) => {
    iam.authenticate.mockResolvedValue(principal(role));
    expect((await fetch(`${url}/reports/webhooks`, { headers })).status).toBe(
      403,
    );
  });
  it.each(['limit=101', 'status=UNKNOWN', 'cursor=bad', `tenantId=${id}`])(
    'rejects malformed webhook query %s',
    async (query) => {
      iam.authenticate.mockResolvedValue(principal('ORCA_ADMIN'));
      expect(
        (await fetch(`${url}/reports/webhooks?${query}`, { headers })).status,
      ).toBe(400);
      expect(reports.list).not.toHaveBeenCalled();
    },
  );
});
