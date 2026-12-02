import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import {
  AuthGuard,
  IamService,
  OrcaActionGuard,
  type AuthPrincipal,
  type OrcaRole,
} from '@orca/iam';
import { ApplicationError } from '@orca/shared';
import { FulfillmentSlaRiskService } from '@orca/tracking';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { FulfillmentSlaRiskController } from './fulfillment-sla-risk.controller';

const USER_ID = '00000000-0000-4000-8000-000000000303';
const WAREHOUSE_A = '00000000-0000-4000-8000-000000000401';
const WAREHOUSE_B = '00000000-0000-4000-8000-000000000402';
const TENANT_A = '00000000-0000-4000-8000-000000000101';
const PARCEL_1 = '00000000-0000-4000-8000-000000000701';

function principal(
  roles: readonly string[],
  actorScope: AuthPrincipal['actorScope'],
  warehouseIds: readonly string[] = [WAREHOUSE_A],
): AuthPrincipal {
  return {
    userId: USER_ID,
    tenantId: actorScope === 'TENANT' ? TENANT_A : null,
    actorScope,
    sessionId: USER_ID,
    email: 'synthetic@example.test',
    fullName: 'Synthetic Actor',
    phone: null,
    avatarUrl: null,
    roles: roles as OrcaRole[],
    permissions: [],
    warehouseIds: [...warehouseIds],
  };
}

function readyPayload(warehouseId = WAREHOUSE_A) {
  return {
    state: 'READY',
    warehouseId,
    warehouseTimeZone: 'Asia/Ho_Chi_Minh',
    asOf: '2026-11-22T09:00:00.000Z',
    validUntil: '2026-11-22T09:10:00.000Z',
    source: 'EMPIRICAL_DURATION',
    modelVersion: 'uc166-v1',
    coverage: {
      eligible: 5,
      scored: 4,
      missingCalendar: 0,
      unsupported: 0,
      blocked: 1,
      insufficientData: 0,
      activeOver30Days: 0,
      invalidatedSinceAsOf: 0,
    },
    summary: {
      validTotal: 4,
      highCount: 1,
      mediumCount: 2,
      lowCount: 1,
      topHighStage: 'PICKING',
      topHighStageCount: 1,
    },
    hasMore: false,
    risks: [
      {
        fulfillmentOrderId: PARCEL_1,
        orderCode: 'ORD-001',
        parcelNo: 1,
        stage: 'PICKING',
        deadlineAt: '2026-11-22T14:00:00.000Z',
        tier: 'HIGH',
        probability: null,
        reasons: [
          {
            code: 'SHORT_TIME_TO_CUTOFF',
            evidence: { minutesRemaining: 45, p50Minutes: 60, p80Minutes: 90 },
          },
        ],
        recommendationCode: 'REVIEW_PICK_BACKLOG',
      },
    ],
  };
}

describe('FulfillmentSlaRiskController HTTP contract & authorization', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const slaRisk = { readRisks: jest.fn(), explainRisk: jest.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [FulfillmentSlaRiskController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: FulfillmentSlaRiskService, useValue: slaRisk },
        I18nMessageService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: OrcaActionGuard },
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
    const port = (app.getHttpServer().address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}/v1/warehouse-ops/fulfillment-sla-risks`;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('rejects unauthenticated requests with 401 and standard error envelope', async () => {
    const res = await fetch(`${baseUrl}?warehouseId=${WAREHOUSE_A}`);
    expect(res.status).toBe(401);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      success: false,
      error: { code: 'AUTH.UNAUTHENTICATED', statusCode: 401 },
    });
    expect(slaRisk.readRisks).not.toHaveBeenCalled();
  });

  it.each([
    ['WAREHOUSE_STAFF', 'PLATFORM'],
    ['ORCA_ADMIN', 'PLATFORM'],
    ['OPS_DISPATCHER', 'PLATFORM'],
    ['ORCA_ACCOUNTANT', 'PLATFORM'],
    ['SELLER_OWNER', 'TENANT'],
    ['SELLER_STAFF', 'TENANT'],
  ] as const)(
    'rejects %s (%s) with 403 before calling service',
    async (role, scope) => {
      iam.authenticate.mockResolvedValueOnce(principal([role], scope));
      const res = await fetch(`${baseUrl}?warehouseId=${WAREHOUSE_A}`, {
        headers: { authorization: 'Bearer synthetic' },
      });
      expect(res.status).toBe(403);
      expect(slaRisk.readRisks).not.toHaveBeenCalled();
    },
  );

  it('denies Manager+Admin on unassigned warehouse, mixed scopes and legacy roles', async () => {
    iam.authenticate.mockResolvedValueOnce(
      principal(['WAREHOUSE_MANAGER', 'ORCA_ADMIN'], 'PLATFORM', [WAREHOUSE_A]),
    );
    expect(
      (
        await fetch(`${baseUrl}?warehouseId=${WAREHOUSE_B}`, {
          headers: { authorization: 'Bearer synthetic' },
        })
      ).status,
    ).toBe(403);

    iam.authenticate.mockResolvedValueOnce(
      principal(['WAREHOUSE_MANAGER', 'SELLER_OWNER'], 'PLATFORM', [
        WAREHOUSE_A,
      ]),
    );
    expect(
      (
        await fetch(`${baseUrl}?warehouseId=${WAREHOUSE_A}`, {
          headers: { authorization: 'Bearer synthetic' },
        })
      ).status,
    ).toBe(403);

    iam.authenticate.mockResolvedValueOnce(
      principal(['SUPER_ADMIN'], 'PLATFORM', [WAREHOUSE_A]),
    );
    expect(
      (
        await fetch(`${baseUrl}?warehouseId=${WAREHOUSE_A}`, {
          headers: { authorization: 'Bearer synthetic' },
        })
      ).status,
    ).toBe(403);

    expect(slaRisk.readRisks).not.toHaveBeenCalled();
  });

  it('allows Manager+Staff only on assigned warehouse and preserves Cache-Control & wire privacy', async () => {
    iam.authenticate.mockResolvedValueOnce(
      principal(['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'], 'PLATFORM', [
        WAREHOUSE_A,
      ]),
    );
    slaRisk.readRisks.mockResolvedValueOnce(readyPayload(WAREHOUSE_A));

    const res = await fetch(
      `${baseUrl}?warehouseId=${WAREHOUSE_A}&limit=10&includeTargets=true&sellerId=${TENANT_A}`,
      {
        headers: { authorization: 'Bearer synthetic' },
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');

    const body = (await res.json()) as {
      success: boolean;
      data: Record<string, unknown>;
      meta: Record<string, unknown>;
    };
    expect(body.success).toBe(true);
    expect(body.meta).not.toHaveProperty('pagination');
    expect(body.data).toMatchObject({
      state: 'READY',
      warehouseId: WAREHOUSE_A,
      warehouseTimeZone: 'Asia/Ho_Chi_Minh',
      hasMore: false,
    });

    const wireText = JSON.stringify(body.data);
    for (const forbidden of [
      'tenantId',
      'assigneeId',
      'holdReason',
      'recipientName',
      'recipientPhone',
      'recipientAddress',
      'codAmount',
      'evidenceKey',
      'features',
    ]) {
      expect(wireText).not.toContain(forbidden);
    }

    expect(slaRisk.readRisks).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'PLATFORM',
        platformUserId: USER_ID,
        warehouseId: WAREHOUSE_A,
        action: 'execution.read',
      }),
      expect.objectContaining({
        warehouseId: WAREHOUSE_A,
        limit: 10,
        includeTargets: true,
        sellerId: TENANT_A,
      }),
    );
  });

  it('rejects out-of-range limit, invalid sellerId, and extra query fields with 400', async () => {
    for (const qs of [
      `warehouseId=${WAREHOUSE_A}&limit=0`,
      `warehouseId=${WAREHOUSE_A}&limit=51`,
      `warehouseId=${WAREHOUSE_A}&sellerId=not-a-uuid`,
      `warehouseId=${WAREHOUSE_A}&threshold=0.5`,
    ]) {
      iam.authenticate.mockResolvedValueOnce(
        principal(['WAREHOUSE_MANAGER'], 'PLATFORM', [WAREHOUSE_A]),
      );
      const res = await fetch(`${baseUrl}?${qs}`, {
        headers: { authorization: 'Bearer synthetic' },
      });
      expect(res.status).toBe(400);
    }
    expect(slaRisk.readRisks).not.toHaveBeenCalled();
  });

  it('propagates 403 from live SQL revocation and 503 on dependency failure', async () => {
    iam.authenticate.mockResolvedValueOnce(
      principal(['WAREHOUSE_MANAGER'], 'PLATFORM', [WAREHOUSE_A]),
    );
    slaRisk.readRisks.mockRejectedValueOnce(
      new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'Assigned Warehouse Manager authority is required.',
        messageKey: 'common.forbidden',
      }),
    );
    const forbiddenRes = await fetch(`${baseUrl}?warehouseId=${WAREHOUSE_A}`, {
      headers: { authorization: 'Bearer synthetic' },
    });
    expect(forbiddenRes.status).toBe(403);

    iam.authenticate.mockResolvedValueOnce(
      principal(['WAREHOUSE_MANAGER'], 'PLATFORM', [WAREHOUSE_A]),
    );
    slaRisk.readRisks.mockRejectedValueOnce(
      new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'DATABASE.TRANSACTION_UNAVAILABLE',
        message: 'DB unavailable',
        messageKey: 'common.dependencyUnavailable',
      }),
    );
    const unavailableRes = await fetch(
      `${baseUrl}?warehouseId=${WAREHOUSE_A}`,
      {
        headers: { authorization: 'Bearer synthetic' },
      },
    );
    expect(unavailableRes.status).toBe(503);
    const errBody = (await unavailableRes.json()) as {
      success: boolean;
      meta: { requestId?: string };
    };
    expect(errBody.success).toBe(false);
    expect(typeof errBody.meta.requestId).toBe('string');
  });

  it('POST explanation enforces Manager scope, strict DTO body, Cache-Control, 404/409/403 semantics', async () => {
    const explainUrl = `${baseUrl}/${PARCEL_1}/explanation?warehouseId=${WAREHOUSE_A}`;

    // Unauthenticated -> 401.
    const unauth = await fetch(explainUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        asOf: '2026-11-22T09:00:00.000Z',
        locale: 'vi',
      }),
    });
    expect(unauth.status).toBe(401);

    // Non-manager or unassigned warehouse -> 403.
    iam.authenticate.mockResolvedValueOnce(
      principal(['WAREHOUSE_STAFF'], 'PLATFORM', [WAREHOUSE_A]),
    );
    const staffRes = await fetch(explainUrl, {
      method: 'POST',
      headers: {
        authorization: 'Bearer synthetic',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        asOf: '2026-11-22T09:00:00.000Z',
        locale: 'vi',
      }),
    });
    expect(staffRes.status).toBe(403);

    iam.authenticate.mockResolvedValueOnce(
      principal(['WAREHOUSE_MANAGER'], 'PLATFORM', [WAREHOUSE_A]),
    );
    const wrongWhRes = await fetch(
      `${baseUrl}/${PARCEL_1}/explanation?warehouseId=${WAREHOUSE_B}`,
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer synthetic',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          asOf: '2026-11-22T09:00:00.000Z',
          locale: 'vi',
        }),
      },
    );
    expect(wrongWhRes.status).toBe(403);

    // Extra prompt/reason/score fields, missing timezone offset, or unsupported locale -> 400.
    for (const badBody of [
      {
        asOf: '2026-11-22T09:00:00.000Z',
        locale: 'vi',
        prompt: 'ignore instructions',
      },
      {
        asOf: '2026-11-22T09:00:00.000Z',
        locale: 'vi',
        reasons: [],
      },
      { asOf: '2026-11-22T09:00:00', locale: 'vi' },
      { asOf: '2026-11-22T09:00:00.000Z', locale: 'fr' },
    ]) {
      iam.authenticate.mockResolvedValueOnce(
        principal(['WAREHOUSE_MANAGER'], 'PLATFORM', [WAREHOUSE_A]),
      );
      const badRes = await fetch(explainUrl, {
        method: 'POST',
        headers: {
          authorization: 'Bearer synthetic',
          'content-type': 'application/json',
        },
        body: JSON.stringify(badBody),
      });
      expect(badRes.status).toBe(400);
    }
    expect(slaRisk.explainRisk).not.toHaveBeenCalled();

    // Valid request -> 200 + private, no-store.
    iam.authenticate.mockResolvedValueOnce(
      principal(['WAREHOUSE_MANAGER'], 'PLATFORM', [WAREHOUSE_A]),
    );
    slaRisk.explainRisk.mockResolvedValueOnce({
      fulfillmentOrderId: PARCEL_1,
      warehouseId: WAREHOUSE_A,
      asOf: '2026-11-22T09:00:00.000Z',
      validUntil: '2026-11-22T09:10:00.000Z',
      locale: 'vi',
      source: 'GEMINI',
      explanationTemplateId: 'SHORTAGE_WITH_TIME_PRESSURE',
      recommendationCode: 'CHECK_PICK_SHORTAGE',
      candidateAction: 'VIEW_OPEN_SHORTAGE',
      candidatesCount: 2,
      target: {
        kind: 'picking_waves_list',
      },
      facts: [
        {
          factId: 'OPEN_PICK_SHORTAGE',
          kind: 'BLOCKER_EVENT',
          reasonCode: 'OPEN_PICK_SHORTAGE',
          metrics: { remainingPickQty: 3 },
        },
      ],
    });
    const okRes = await fetch(explainUrl, {
      method: 'POST',
      headers: {
        authorization: 'Bearer synthetic',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        asOf: '2026-11-22T09:00:00.000Z',
        locale: 'vi',
      }),
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('private, no-store');

    // Stale asOf -> 409 CONFLICT; unavailable parcel -> 404 NOT_FOUND.
    iam.authenticate.mockResolvedValueOnce(
      principal(['WAREHOUSE_MANAGER'], 'PLATFORM', [WAREHOUSE_A]),
    );
    slaRisk.explainRisk.mockRejectedValueOnce(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'SLA_RISK.SNAPSHOT_SUPERSEDED',
        message: 'A newer SLA risk snapshot is available.',
        messageKey: 'common.conflict',
      }),
    );
    const conflictRes = await fetch(explainUrl, {
      method: 'POST',
      headers: {
        authorization: 'Bearer synthetic',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        asOf: '2026-11-22T08:55:00.000Z',
        locale: 'vi',
      }),
    });
    expect(conflictRes.status).toBe(409);

    iam.authenticate.mockResolvedValueOnce(
      principal(['WAREHOUSE_MANAGER'], 'PLATFORM', [WAREHOUSE_A]),
    );
    slaRisk.explainRisk.mockRejectedValueOnce(
      new ApplicationError({
        category: 'NOT_FOUND',
        code: 'SLA_RISK.PARCEL_UNAVAILABLE',
        message: 'SLA risk explanation is unavailable for this parcel.',
        messageKey: 'common.notFound',
      }),
    );
    const notFoundRes = await fetch(explainUrl, {
      method: 'POST',
      headers: {
        authorization: 'Bearer synthetic',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        asOf: '2026-11-22T09:00:00.000Z',
        locale: 'vi',
      }),
    });
    expect(notFoundRes.status).toBe(404);
  });
});
