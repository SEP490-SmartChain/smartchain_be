import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  AuthGuard,
  IamService,
  OrcaActionGuard,
  type AuthPrincipal,
  type OrcaRole,
} from '@orca/iam';
import { FulfillmentSlaRiskProviderModule } from '@orca/platform';
import {
  FulfillmentSlaRiskService,
  FulfillmentSlaRiskWorkerModule,
  TrackingModule,
} from '@orca/tracking';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { FulfillmentSlaRiskController } from './fulfillment-sla-risk.controller';

const WAREHOUSE_A = '00000400-0000-4000-8000-000000000001';
const WAREHOUSE_B = '00000400-0000-4000-8000-000000000002';
const MANAGER_ID = '00000300-0000-4000-8000-000000000003';
const GOLDEN_PATH = resolve(
  __dirname,
  '../../../../../tools/fulfillment-sla-risk/golden-vectors.json',
);

interface StatefulSqlRow {
  readonly fulfillmentOrderId: string;
  readonly orderCode: string;
  readonly parcelNo: number;
  readonly stage:
    | 'WAITING_PICK'
    | 'PICKING'
    | 'WAITING_PACK'
    | 'WAITING_LABEL'
    | 'WAITING_HANDOVER';
  readonly deadlineAt: string;
  readonly tier: 'HIGH' | 'MEDIUM' | 'LOW';
  readonly rankScore: number;
  readonly probability: number | null;
  readonly recommendationCode: string;
  readonly reasons: readonly {
    code: string;
    evidence: Record<string, unknown>;
  }[];
  handedOver: boolean;
  held: boolean;
  calendarChanged: boolean;
}

function makeManager(
  warehouses: readonly string[] = [WAREHOUSE_A],
): AuthPrincipal {
  return {
    userId: MANAGER_ID,
    tenantId: null,
    actorScope: 'PLATFORM',
    sessionId: MANAGER_ID,
    email: 'manager@example.test',
    fullName: 'Warehouse Manager',
    phone: null,
    avatarUrl: null,
    roles: ['WAREHOUSE_MANAGER'] as OrcaRole[],
    permissions: [],
    warehouseIds: [...warehouses],
  };
}

describe('FulfillmentSlaRisk real HTTP + DI integration (stateful projection)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let currentNowMs: number;
  let assignedManagerWarehouses: Set<string>;
  let rowsByWarehouse: Map<string, StatefulSqlRow[]>;
  let asOfIso: string;
  const iam = { authenticate: jest.fn() };

  beforeAll(async () => {
    currentNowMs = Date.parse('2026-11-22T09:05:00.000Z');
    asOfIso = '2026-11-22T09:00:00.000Z';
    assignedManagerWarehouses = new Set([WAREHOUSE_A]);
    rowsByWarehouse = new Map();

    const fakePrisma = {
      withOrcaActor: async (
        ctx: OrcaDatabaseContext,
        fn: (tx: {
          $queryRaw: (
            q: TemplateStringsArray,
            ...v: unknown[]
          ) => Promise<unknown>;
        }) => Promise<unknown>,
      ) => {
        return fn({
          $queryRaw: async (_q: unknown, ...params: unknown[]) => {
            const values =
              _q &&
              typeof _q === 'object' &&
              'values' in _q &&
              Array.isArray((_q as { values: unknown[] }).values)
                ? (_q as { values: unknown[] }).values
                : params;
            const warehouseId = String(values[0] ?? ctx.warehouseId ?? '');
            const limit = Number(values[1] ?? 20);
            const ttlSeconds = Number(values[2] ?? 600);
            const mode = String(values[3] ?? 'serve');

            if (
              ctx.actorScope !== 'PLATFORM' ||
              ctx.action !== 'execution.read' ||
              !assignedManagerWarehouses.has(warehouseId)
            ) {
              throw Object.assign(
                new Error('Assigned Warehouse Manager authority is required'),
                { code: '42501' },
              );
            }

            if (mode !== 'serve') {
              return [
                {
                  result: {
                    state: 'DISABLED',
                    warehouseId,
                    warehouseTimeZone: 'Asia/Ho_Chi_Minh',
                    asOf: null,
                    validUntil: null,
                    source: null,
                    modelVersion: null,
                    coverage: null,
                    summary: null,
                    hasMore: false,
                    risks: [],
                  },
                },
              ];
            }

            const validUntilMs = Date.parse(asOfIso) + ttlSeconds * 1000;
            const validUntil = new Date(validUntilMs).toISOString();
            const allRows = rowsByWarehouse.get(warehouseId) ?? [];

            if (currentNowMs > validUntilMs) {
              return [
                {
                  result: {
                    state: 'STALE',
                    warehouseId,
                    warehouseTimeZone: 'Asia/Ho_Chi_Minh',
                    asOf: asOfIso,
                    validUntil,
                    source: 'EMPIRICAL_DURATION',
                    modelVersion: 'uc166-v1',
                    coverage: {
                      eligible: allRows.length,
                      scored: allRows.length,
                      missingCalendar: 0,
                      unsupported: 0,
                      blocked: 0,
                      insufficientData: 0,
                      activeOver30Days: 0,
                      invalidatedSinceAsOf: 0,
                    },
                    summary: null,
                    hasMore: false,
                    risks: [],
                  },
                },
              ];
            }

            const valid = allRows.filter(
              (r) =>
                !r.handedOver &&
                !r.held &&
                !r.calendarChanged &&
                Date.parse(r.deadlineAt) > currentNowMs,
            );
            const invalidated = allRows.length - valid.length;
            const tierWeight = (t: string) =>
              t === 'HIGH' ? 3 : t === 'MEDIUM' ? 2 : 1;
            const sorted = [...valid].sort(
              (a, b) =>
                tierWeight(b.tier) - tierWeight(a.tier) ||
                b.rankScore - a.rankScore ||
                Date.parse(a.deadlineAt) - Date.parse(b.deadlineAt) ||
                a.fulfillmentOrderId.localeCompare(b.fulfillmentOrderId),
            );
            const top = sorted.slice(0, limit);
            const highRows = valid.filter((r) => r.tier === 'HIGH');
            const stageCounts = new Map<string, number>();
            for (const hr of highRows) {
              stageCounts.set(hr.stage, (stageCounts.get(hr.stage) ?? 0) + 1);
            }
            const topStage = [...stageCounts.entries()].sort(
              (a, b) => b[1] - a[1],
            )[0];
            const isStaleAll = allRows.length > 0 && valid.length === 0;

            return [
              {
                result: {
                  state: isStaleAll ? 'STALE' : 'READY',
                  warehouseId,
                  warehouseTimeZone: 'Asia/Ho_Chi_Minh',
                  asOf: asOfIso,
                  validUntil,
                  source: 'EMPIRICAL_DURATION',
                  modelVersion: 'uc166-v1',
                  coverage: {
                    eligible: allRows.length,
                    scored: allRows.length,
                    missingCalendar: 0,
                    unsupported: 0,
                    blocked: 0,
                    insufficientData: 0,
                    activeOver30Days: 0,
                    invalidatedSinceAsOf: invalidated,
                  },
                  summary: isStaleAll
                    ? null
                    : {
                        validTotal: valid.length,
                        highCount: highRows.length,
                        mediumCount: valid.filter((r) => r.tier === 'MEDIUM')
                          .length,
                        lowCount: valid.filter((r) => r.tier === 'LOW').length,
                        topHighStage: topStage?.[0] ?? null,
                        topHighStageCount: topStage?.[1] ?? 0,
                      },
                  hasMore: valid.length > limit,
                  risks: isStaleAll
                    ? []
                    : top.map((r) => ({
                        fulfillmentOrderId: r.fulfillmentOrderId,
                        orderCode: r.orderCode,
                        parcelNo: r.parcelNo,
                        stage: r.stage,
                        deadlineAt: r.deadlineAt,
                        tier: r.tier,
                        probability: r.probability,
                        reasons: r.reasons,
                        recommendationCode: r.recommendationCode,
                      })),
                },
              },
            ];
          },
        });
      },
    };

    const configValues: Record<string, string> = {
      FULFILLMENT_SLA_RISK_MODE: 'serve',
      FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES: WAREHOUSE_A,
      FULFILLMENT_SLA_RISK_TTL_SECONDS: '600',
    };

    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        TrackingModule,
      ],
      controllers: [FulfillmentSlaRiskController],
      providers: [
        I18nMessageService,
        { provide: IamService, useValue: iam },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: OrcaActionGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(fakePrisma)
      .overrideProvider(ConfigService)
      .useValue({ get: (key: string) => configValues[key] })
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
    const port = (app.getHttpServer().address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}/v1/warehouse-ops/fulfillment-sla-risks`;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    currentNowMs = Date.parse('2026-11-22T09:05:00.000Z');
    assignedManagerWarehouses = new Set([WAREHOUSE_A]);
    iam.authenticate.mockResolvedValue(makeManager([WAREHOUSE_A, WAREHOUSE_B]));
    rowsByWarehouse.set(WAREHOUSE_A, [
      {
        fulfillmentOrderId: '00000000-0000-4000-8000-000000000002',
        orderCode: 'SAME-001',
        parcelNo: 1,
        stage: 'PICKING',
        deadlineAt: '2026-11-22T10:00:00.000Z',
        tier: 'HIGH',
        rankScore: 80,
        probability: null,
        recommendationCode: 'REVIEW_PICK_BACKLOG',
        reasons: [
          { code: 'SHORT_TIME_TO_CUTOFF', evidence: { minutesRemaining: 55 } },
        ],
        handedOver: false,
        held: false,
        calendarChanged: false,
      },
      {
        fulfillmentOrderId: '00000000-0000-4000-8000-000000000001',
        orderCode: 'SAME-001',
        parcelNo: 2,
        stage: 'WAITING_PACK',
        deadlineAt: '2026-11-22T10:00:00.000Z',
        tier: 'HIGH',
        rankScore: 80,
        probability: null,
        recommendationCode: 'REVIEW_PACK_QUEUE',
        reasons: [
          { code: 'SHORT_TIME_TO_CUTOFF', evidence: { minutesRemaining: 55 } },
        ],
        handedOver: false,
        held: false,
        calendarChanged: false,
      },
      {
        fulfillmentOrderId: '00000000-0000-4000-8000-000000000003',
        orderCode: 'ORD-LATER',
        parcelNo: 1,
        stage: 'WAITING_HANDOVER',
        deadlineAt: '2026-11-22T09:07:00.000Z',
        tier: 'MEDIUM',
        rankScore: 20,
        probability: null,
        recommendationCode: 'REVIEW_HANDOVER_QUEUE',
        reasons: [
          { code: 'SHORT_TIME_TO_CUTOFF', evidence: { minutesRemaining: 2 } },
        ],
        handedOver: false,
        held: false,
        calendarChanged: false,
      },
    ]);
    rowsByWarehouse.set(WAREHOUSE_B, []);
  });

  it('orders top-K with deterministic UUID tie-break and refills when a parcel passes deadline or changes state', async () => {
    // Limit=2 selects the two HIGH parcels sorted by UUID ascending tie-break.
    const r1 = await fetch(`${baseUrl}?warehouseId=${WAREHOUSE_A}&limit=2`, {
      headers: { authorization: 'Bearer synthetic' },
    });
    expect(r1.status).toBe(200);
    const b1 = (await r1.json()) as {
      data: {
        state: string;
        hasMore: boolean;
        risks: { fulfillmentOrderId: string }[];
      };
    };
    expect(b1.data.state).toBe('READY');
    expect(b1.data.hasMore).toBe(true);
    expect(b1.data.risks.map((r) => r.fulfillmentOrderId)).toEqual([
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
    ]);

    // Parcel 1 is handed over and parcel 3 passes its 09:07 cutoff before GET:
    // both are filtered before LIMIT, invalidatedSinceAsOf=2, hasMore=false.
    rowsByWarehouse.get(WAREHOUSE_A)![1]!.handedOver = true;
    currentNowMs = Date.parse('2026-11-22T09:07:00.000Z');

    const r2 = await fetch(`${baseUrl}?warehouseId=${WAREHOUSE_A}&limit=2`, {
      headers: { authorization: 'Bearer synthetic' },
    });
    const b2 = (await r2.json()) as {
      data: {
        state: string;
        hasMore: boolean;
        coverage: { invalidatedSinceAsOf: number };
        risks: { fulfillmentOrderId: string }[];
      };
    };
    expect(b2.data.state).toBe('READY');
    expect(b2.data.hasMore).toBe(false);
    expect(b2.data.coverage.invalidatedSinceAsOf).toBe(2);
    expect(b2.data.risks.map((r) => r.fulfillmentOrderId)).toEqual([
      '00000000-0000-4000-8000-000000000002',
    ]);
  });

  it('denies access immediately when warehouse assignment is revoked in DB even with non-expired JWT', async () => {
    assignedManagerWarehouses.clear();
    const res = await fetch(`${baseUrl}?warehouseId=${WAREHOUSE_A}`, {
      headers: { authorization: 'Bearer synthetic' },
    });
    expect(res.status).toBe(403);
  });

  it('returns STALE when TTL expires or calendar changes invalidate every scored row', async () => {
    rowsByWarehouse.get(WAREHOUSE_A)!.forEach((r) => {
      r.calendarChanged = true;
    });
    const res = await fetch(`${baseUrl}?warehouseId=${WAREHOUSE_A}`, {
      headers: { authorization: 'Bearer synthetic' },
    });
    const body = (await res.json()) as {
      data: { state: string; risks: unknown[] };
    };
    expect(body.data.state).toBe('STALE');
    expect(body.data.risks).toEqual([]);
  });
});

// Real PostgreSQL disposable DB verification when run via scripts/run-allocation-tests.mjs (M3).
const disposableWorkerUrl = process.env['ALLOCATION_TEST_WORKER_URL'];
(disposableWorkerUrl ? describe : describe.skip)(
  'UC-166 real PostgreSQL worker + API integration',
  () => {
    const DB_WH1 = '00000400-0000-0000-0000-000000000001';
    const DB_WH2 = '00000400-0000-0000-0000-000000000002';
    const DB_MGR = '00000300-0000-0000-0000-000000000003';
    const DB_TENANT_1 = '00000100-0000-0000-0000-000000000001';
    const DB_TENANT_2 = '00000100-0000-0000-0000-000000000002';
    const DB_ORD_1 = '00007700-0000-4000-8000-000000000001';
    const DB_ORD_2 = '00007700-0000-4000-8000-000000000002';
    const DB_PARCEL_1 = '00007710-0000-4000-8000-000000000001';
    const DB_PARCEL_2 = '00007710-0000-4000-8000-000000000002';

    let owner: PrismaClient;
    let workerPrisma: PrismaService;
    let appPrisma: PrismaService;
    let tempDir: string;
    let empPath: string;
    let empDigest: string;
    let empDecisionPath: string;
    let empDecisionDigest: string;

    beforeAll(async () => {
      const ownerUrl = process.env['ALLOCATION_TEST_OWNER_URL']!;
      const appUrl = process.env['ALLOCATION_TEST_APP_URL']!;
      owner = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
      workerPrisma = new PrismaService({
        datasources: { db: { url: disposableWorkerUrl } },
      });
      appPrisma = new PrismaService({ datasources: { db: { url: appUrl } } });

      // Seed active warehouse calendar, Manager assignment, and 2 pre-deadline parcels across 2 sellers first
      // so we compute exact BR-21 remaining minutes from PostgreSQL (M1: wall-clock independent tier margins!).
      await owner.$executeRawUnsafe(`
        UPDATE public.warehouses
        SET time_zone = 'Asia/Ho_Chi_Minh',
            cutoff_minute = 840,
            working_days = ARRAY[1,2,3,4,5,6,7],
            closed_dates = ARRAY[]::text[],
            operating_start_minute = 0,
            operating_end_minute = 1440
        WHERE id = '${DB_WH1}'::uuid
      `);
      await owner.$executeRawUnsafe(`
        UPDATE public.platform_user_warehouses
        SET revoked_at = NULL
        WHERE platform_user_id = '${DB_MGR}'::uuid AND warehouse_id = '${DB_WH1}'::uuid
      `);
      await owner.$executeRawUnsafe(`
        INSERT INTO public.orders (
          id, tenant_id, external_order_code, source_channel,
          recipient_name, recipient_phone, recipient_address, to_province_code, to_ward_code,
          declared_value, cod_amount, total_amount, shipping_fee_payer, customer_shipping_fee,
          status, kind, created_at, updated_at
        ) VALUES
          ('${DB_ORD_1}', '${DB_TENANT_1}', 'INT-SLA-01', 'MANUAL',
           'Synthetic 1', '0900000101', '123 Test', '79', '26734',
           100000, 0, 100000, 'SENDER', 0, 'ALLOCATED', 'SALES', now() - interval '2 hours', now()),
          ('${DB_ORD_2}', '${DB_TENANT_2}', 'INT-SLA-02', 'MANUAL',
           'Synthetic 2', '0900000102', '456 Test', '79', '26734',
           100000, 0, 100000, 'SENDER', 0, 'ALLOCATED', 'SALES', now() - interval '1 hour', now())
        ON CONFLICT (id) DO NOTHING
      `);
      await owner.$executeRawUnsafe(`
        INSERT INTO public.fulfillment_orders (
          id, tenant_id, parent_order_id, warehouse_id, sequence_no,
          cod_amount, chargeable_weight_g, status, pick_assigned_at, picked_at, created_at, updated_at, version
        ) VALUES
          ('${DB_PARCEL_1}', '${DB_TENANT_1}', '${DB_ORD_1}', '${DB_WH1}', 1,
           0, 500, 'PICKING', now() - interval '45 minutes', NULL, now() - interval '2 hours', now(), 1),
          ('${DB_PARCEL_2}', '${DB_TENANT_2}', '${DB_ORD_2}', '${DB_WH1}', 1,
           0, 500, 'PICKED', now() - interval '40 minutes', now() - interval '15 minutes', now() - interval '1 hour', now(), 1)
        ON CONFLICT (id) DO NOTHING
      `);
      await owner.$executeRawUnsafe(`
        UPDATE public.warehouses
        SET closed_dates = ARRAY[to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD')]
        WHERE id = '${DB_WH1}'::uuid
      `);

      // Compute exact BR-21 remaining minutes from Postgres so PICKING is guaranteed HIGH and WAITING_PACK is guaranteed LOW at any hour of day.
      const remRows = await owner.$queryRawUnsafe<{ rem_min: number }[]>(`
        SELECT greatest(60, ceil(extract(epoch FROM (
          public.orca_sla_handover_deadline('${DB_WH1}'::uuid, now() - interval '2 hours') - now()
        )) / 60.0))::integer AS rem_min
      `);
      const remMin = remRows[0]?.rem_min ?? 1800;

      // Configure empirical artifact covering PICKING & WAITING_PACK in DB_WH1 with clear margins around BR-21 remaining minutes.
      const fixture = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as {
        empiricalArtifact: {
          cohorts: Record<string, Record<string, unknown>>;
          [k: string]: unknown;
        };
      };
      const tunedArtifact = {
        ...fixture.empiricalArtifact,
        supportedWarehouses: [DB_WH1],
        supportedOrderKinds: ['SALES', 'WITHDRAWAL'],
        cohorts: {
          ...fixture.empiricalArtifact.cohorts,
          [`${DB_WH1}|PICKING|SALES|*|*|*`]: {
            p50Minutes: remMin + 120,
            p80Minutes: remMin + 240,
            distinctParcels: 45,
            observationCount: 55,
            distinguishesLoad: false,
          },
          [`${DB_WH1}|WAITING_PACK|SALES|*|*|*`]: {
            p50Minutes: 5,
            p80Minutes: 10,
            distinctParcels: 40,
            observationCount: 45,
            distinguishesLoad: false,
          },
        },
      };
      tempDir = mkdtempSync(join(tmpdir(), 'uc166-int-'));
      const raw = JSON.stringify(tunedArtifact);
      empPath = join(tempDir, 'empirical.json');
      writeFileSync(empPath, raw, 'utf8');
      empDigest = createHash('sha256').update(raw).digest('hex');

      const decisionRaw = JSON.stringify({
        schemaVersion: '1.0',
        warehouseId: DB_WH1,
        warehouseTimeZone: 'Asia/Ho_Chi_Minh',
        source: 'EMPIRICAL_DURATION',
        modelVersion: String(fixture.empiricalArtifact['modelVersion']),
        artifactDigest: empDigest,
        datasetDigest: 'a'.repeat(64),
        evaluationReportSha256: 'b'.repeat(64),
        evaluatedAt: '2026-11-22T00:00:00.000Z',
        gatePassed: true,
        approvedProbabilityBins: [],
      });
      empDecisionPath = join(tempDir, 'empirical-release-decision.json');
      writeFileSync(empDecisionPath, decisionRaw, 'utf8');
      empDecisionDigest = createHash('sha256')
        .update(decisionRaw)
        .digest('hex');
    });

    afterAll(async () => {
      rmSync(tempDir, { recursive: true, force: true });
      await workerPrisma.$disconnect();
      await appPrisma.$disconnect();
      await owner.$disconnect();
    });

    it('captures, scores, serves summary, enforces pilot scope/revocation, invalidates on handover and reclaims across buckets on real PostgreSQL', async () => {
      const envMap: Record<string, string> = {
        FULFILLMENT_SLA_RISK_MODE: 'serve',
        FULFILLMENT_SLA_RISK_SOURCE: 'EMPIRICAL_DURATION',
        FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES: DB_WH1,
        FULFILLMENT_SLA_RISK_ARTIFACT_PATH: empPath,
        FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST: empDigest,
        FULFILLMENT_SLA_RISK_RELEASE_DECISION_PATH: empDecisionPath,
        FULFILLMENT_SLA_RISK_RELEASE_DECISION_DIGEST: empDecisionDigest,
        FULFILLMENT_SLA_RISK_TTL_SECONDS: '600',
      };
      const workerMod = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
          FulfillmentSlaRiskWorkerModule.register(
            FulfillmentSlaRiskProviderModule,
          ),
        ],
      })
        .overrideProvider(PrismaService)
        .useValue(workerPrisma)
        .overrideProvider(ConfigService)
        .useValue({ get: (k: string) => envMap[k] })
        .compile();

      const apiMod = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
          TrackingModule.withExplanation(FulfillmentSlaRiskProviderModule),
        ],
        controllers: [FulfillmentSlaRiskController],
      })
        .overrideProvider(PrismaService)
        .useValue(appPrisma)
        .overrideProvider(ConfigService)
        .useValue({ get: (k: string) => envMap[k] })
        .compile();

      const workerSvc = workerMod.get(FulfillmentSlaRiskService);
      const controller = apiMod.get(FulfillmentSlaRiskController);
      const dbManager: AuthPrincipal = {
        ...makeManager([DB_WH1]),
        userId: DB_MGR,
        sessionId: DB_MGR,
      };

      // 0. H1: A shadow-mode COMPLETE snapshot inside TTL MUST NEVER be served after switching to serve mode!
      envMap['FULFILLMENT_SLA_RISK_MODE'] = 'shadow';
      await workerSvc.processWarehouseBucket(
        DB_WH1,
        new Date(Date.now() - 300_000),
        'shadow',
      );
      envMap['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      const afterShadowSwitch = await controller.list(dbManager, {
        warehouseId: DB_WH1,
        limit: 20,
      });
      expect(afterShadowSwitch.state).toBe('WARMING_UP');
      expect(afterShadowSwitch.risks).toEqual([]);
      await expect(
        controller.explain(
          dbManager,
          DB_PARCEL_1,
          { warehouseId: DB_WH1 },
          { asOf: new Date().toISOString(), locale: 'vi' },
        ),
      ).rejects.toMatchObject({
        category: 'NOT_FOUND',
        code: 'SLA_RISK.PARCEL_UNAVAILABLE',
      });

      // 1. Seed an expired CAPTURED run in a prior bucket (H4) and verify runTick reclaims & completes it + captures current bucket.
      const prevRunId = '00007799-0000-4000-8000-000000000001';
      await owner.$executeRawUnsafe(`
        INSERT INTO public.fulfillment_sla_risk_runs (
          id, warehouse_id, bucket_utc, as_of, state, feature_version,
          model_version, source, artifact_digest, approved_for_serve, release_decision_digest,
          scoring_epoch, expected_count, lease_until, lease_token, created_at, updated_at
        ) VALUES (
          '${prevRunId}', '${DB_WH1}', date_trunc('minute', now()) - interval '15 minutes',
          now() - interval '10 minutes', 'CAPTURED', 'v1',
          'uc166-empirical-synthetic-v1', 'EMPIRICAL_DURATION', '${empDigest}', true, '${empDecisionDigest}',
          1, 0, now() - interval '2 minutes', gen_random_uuid(), now() - interval '10 minutes', now() - interval '10 minutes'
        );
      `);

      await workerSvc.runTick(new Date());

      const reclaimedRows = await owner.$queryRawUnsafe<{ state: string }[]>(
        `SELECT state FROM public.fulfillment_sla_risk_runs WHERE id = '${prevRunId}'::uuid`,
      );
      expect(reclaimedRows[0]?.state).toBe('COMPLETE');

      // 2. GET with limit=1 returns top-1 risk while summary reflects full valid counts BEFORE LIMIT.
      const viewTop1 = await controller.list(dbManager, {
        warehouseId: DB_WH1,
        limit: 1,
      });
      expect(viewTop1.state).toBe('READY');
      expect(viewTop1.hasMore).toBe(true);
      expect(viewTop1.risks).toHaveLength(1);
      expect(viewTop1.summary).toMatchObject({
        validTotal: 2,
        highCount: 1,
        lowCount: 1,
        topHighStage: 'PICKING',
        topHighStageCount: 1,
      });

      // 2b. Phase C + Phase D: POST explanation uses live DB projection with zero operational/outbox mutation.
      const outboxBefore = await owner.$queryRawUnsafe<{ cnt: number }[]>(
        `SELECT count(*)::integer AS cnt FROM public.outbox_events`,
      );
      const explainOk = await controller.explain(
        dbManager,
        DB_PARCEL_1,
        { warehouseId: DB_WH1 },
        { asOf: viewTop1.asOf!, locale: 'vi' },
      );
      expect(explainOk.fulfillmentOrderId).toBe(DB_PARCEL_1);
      expect(explainOk.source).toBe('TEMPLATE');
      expect(explainOk.facts.length).toBeGreaterThanOrEqual(1);
      expect(explainOk.facts.length).toBeLessThanOrEqual(2);

      // 2c. H1: Revoking release decision inside TTL immediately blocks BOTH GET and POST!
      envMap['FULFILLMENT_SLA_RISK_RELEASE_DECISION_DIGEST'] = '0'.repeat(64);
      const revokedView = await controller.list(dbManager, {
        warehouseId: DB_WH1,
        limit: 20,
      });
      expect(revokedView.state).toBe('MODEL_UNAVAILABLE');
      expect(revokedView.risks).toEqual([]);
      await expect(
        controller.explain(
          dbManager,
          DB_PARCEL_1,
          { warehouseId: DB_WH1 },
          { asOf: viewTop1.asOf!, locale: 'vi' },
        ),
      ).rejects.toMatchObject({
        category: 'NOT_FOUND',
        code: 'SLA_RISK.PARCEL_UNAVAILABLE',
      });
      envMap['FULFILLMENT_SLA_RISK_RELEASE_DECISION_DIGEST'] =
        empDecisionDigest;

      // Stale asOf for still-valid parcel -> 409 CONFLICT.
      await expect(
        controller.explain(
          dbManager,
          DB_PARCEL_1,
          { warehouseId: DB_WH1 },
          { asOf: '2026-11-20T00:00:00.000Z', locale: 'vi' },
        ),
      ).rejects.toMatchObject({
        category: 'CONFLICT',
        code: 'SLA_RISK.SNAPSHOT_SUPERSEDED',
      });
      const outboxAfter = await owner.$queryRawUnsafe<{ cnt: number }[]>(
        `SELECT count(*)::integer AS cnt FROM public.outbox_events`,
      );
      expect(outboxAfter[0]?.cnt).toBe(outboxBefore[0]?.cnt);

      // 3. M2: removing DB_WH1 from pilot list immediately returns DISABLED even though COMPLETE snapshot exists.
      envMap['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = '';
      const outOfPilot = await controller.list(dbManager, {
        warehouseId: DB_WH1,
        limit: 20,
      });
      expect(outOfPilot.state).toBe('DISABLED');
      expect(outOfPilot.risks).toEqual([]);
      envMap['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = DB_WH1;

      // 4. Unassigned warehouse WH2 is denied with 403 AUTH.FORBIDDEN.
      await expect(
        controller.list(
          { ...dbManager, warehouseIds: [DB_WH1, DB_WH2] },
          { warehouseId: DB_WH2, limit: 20 },
        ),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });

      // 5. Handing over DB_PARCEL_1 invalidates it immediately at GET and recalculates summary.
      await owner.$executeRawUnsafe(`
        UPDATE public.fulfillment_orders
        SET status = 'HANDED_OVER', handed_over_at = now(), version = version + 1
        WHERE id = '${DB_PARCEL_1}'::uuid;
      `);
      const afterHandover = await controller.list(dbManager, {
        warehouseId: DB_WH1,
        limit: 20,
      });
      expect(afterHandover.state).toBe('READY');
      expect(afterHandover.coverage?.invalidatedSinceAsOf).toBe(1);
      expect(afterHandover.summary).toMatchObject({
        validTotal: 1,
        highCount: 0,
        lowCount: 1,
        topHighStage: null,
        topHighStageCount: 0,
      });
      expect(afterHandover.risks.map((r) => r.fulfillmentOrderId)).toEqual([
        DB_PARCEL_2,
      ]);

      // Handed-over parcel is immediately unavailable (404) for explanation too.
      await expect(
        controller.explain(
          dbManager,
          DB_PARCEL_1,
          { warehouseId: DB_WH1 },
          { asOf: afterHandover.asOf!, locale: 'vi' },
        ),
      ).rejects.toMatchObject({
        category: 'NOT_FOUND',
        code: 'SLA_RISK.PARCEL_UNAVAILABLE',
      });

      // 6. Live DB assignment revocation immediately returns 403 AUTH.FORBIDDEN.
      await owner.$executeRawUnsafe(`
        UPDATE public.platform_user_warehouses
        SET revoked_at = now()
        WHERE platform_user_id = '${DB_MGR}'::uuid AND warehouse_id = '${DB_WH1}'::uuid;
      `);
      await expect(
        controller.list(dbManager, { warehouseId: DB_WH1, limit: 20 }),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });

      // Restore assignment cleanly.
      await owner.$executeRawUnsafe(`
        UPDATE public.platform_user_warehouses
        SET revoked_at = NULL
        WHERE platform_user_id = '${DB_MGR}'::uuid AND warehouse_id = '${DB_WH1}'::uuid;
      `);

      // 7. M1: Concurrent status + picked_qty update during RepeatableRead single-statement capture
      // must produce a mutually consistent (fulfillment_status, totalPickedQty) observation.
      const m1Ord = '00007700-0000-4000-8000-000000000003';
      const m1OrderItem = '00007705-0000-4000-8000-000000000003';
      const m1Parcel = '00007710-0000-4000-8000-000000000003';
      const m1Item = '00007720-0000-4000-8000-000000000003';
      const m1Lot = '00007730-0000-4000-8000-000000000003';
      await owner.$executeRawUnsafe(`
        UPDATE public.warehouses
        SET closed_dates = ARRAY[]::text[]
        WHERE id = '${DB_WH1}'::uuid
      `);
      await owner.$executeRawUnsafe(`
        INSERT INTO public.orders (
          id, tenant_id, external_order_code, source_channel,
          recipient_name, recipient_phone, recipient_address, to_province_code, to_ward_code,
          declared_value, cod_amount, total_amount, shipping_fee_payer, customer_shipping_fee,
          status, kind, created_at, updated_at
        ) VALUES (
          '${m1Ord}', '${DB_TENANT_1}', 'INT-SLA-M1', 'MANUAL',
          'Synthetic M1', '0900000103', '789 Test', '79', '26734',
          100000, 0, 100000, 'SENDER', 0, 'ALLOCATED', 'SALES', now() - interval '1 hour', now()
        ) ON CONFLICT (id) DO NOTHING
      `);
      await owner.$executeRawUnsafe(`
        INSERT INTO public.order_items (
          id, tenant_id, order_id, product_id, qty, unit_price, created_at, updated_at
        ) VALUES (
          '${m1OrderItem}', '${DB_TENANT_1}', '${m1Ord}', '00000500-0000-0000-0000-000000000001', 4, 25000, now(), now()
        ) ON CONFLICT (id) DO NOTHING
      `);
      await owner.$executeRawUnsafe(`
        INSERT INTO public.fulfillment_orders (
          id, tenant_id, parent_order_id, warehouse_id, sequence_no,
          cod_amount, chargeable_weight_g, status, pick_assigned_at, created_at, updated_at, version
        ) VALUES (
          '${m1Parcel}', '${DB_TENANT_1}', '${m1Ord}', '${DB_WH1}', 1,
          0, 500, 'PICKING', now() - interval '30 minutes', now() - interval '1 hour', now(), 1
        ) ON CONFLICT (id) DO NOTHING
      `);
      await owner.$executeRawUnsafe(`
        UPDATE public.warehouses
        SET closed_dates = ARRAY[to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD')]
        WHERE id = '${DB_WH1}'::uuid
      `);
      await owner.$executeRawUnsafe(`
        INSERT INTO public.fulfillment_order_items (
          id, tenant_id, fulfillment_order_id, parent_order_item_id, product_id, qty, warehouse_id, updated_at
        ) VALUES (
          '${m1Item}', '${DB_TENANT_1}', '${m1Parcel}', '${m1OrderItem}', '00000500-0000-0000-0000-000000000001', 4, '${DB_WH1}', now()
        ) ON CONFLICT (id) DO NOTHING
      `);
      await owner.$executeRawUnsafe(`
        INSERT INTO public.fulfillment_item_lots (
          id, tenant_id, fulfillment_item_id, stock_id, lot_id, bin_id,
          allocated_qty, picked_qty, returned_qty, version, warehouse_id, product_id, created_at, updated_at
        )
        SELECT '${m1Lot}', s.tenant_id, '${m1Item}', s.id, s.lot_id, s.bin_id,
               4, 0, 0, 1, s.warehouse_id, s.product_id, now(), now()
        FROM public.inventory_stocks s
        WHERE s.tenant_id = '${DB_TENANT_1}'::uuid
          AND s.warehouse_id = '${DB_WH1}'::uuid
          AND s.product_id = '00000500-0000-0000-0000-000000000001'::uuid
          AND s.lot_id IS NOT NULL
          AND s.bin_id IS NOT NULL
        LIMIT 1
        ON CONFLICT (id) DO NOTHING
      `);

      const nextBucket = new Date(Date.now() + 600_000);
      await Promise.all([
        workerSvc.processWarehouseBucket(DB_WH1, nextBucket, 'serve'),
        owner.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`
            UPDATE public.fulfillment_item_lots
            SET picked_qty = 4, updated_at = now()
            WHERE id = '${m1Lot}'::uuid;
          `);
          await tx.$executeRawUnsafe(`
            UPDATE public.fulfillment_orders
            SET status = 'PICKED', picked_at = now(), version = version + 1, updated_at = now()
            WHERE id = '${m1Parcel}'::uuid;
          `);
        }),
      ]);

      const m1Obs = await owner.$queryRawUnsafe<
        {
          fulfillment_status: string;
          fulfillment_version: number;
          picked_qty: number | null;
        }[]
      >(`
        SELECT fulfillment_status, fulfillment_version,
               (features->>'totalPickedQty')::integer AS picked_qty
        FROM public.fulfillment_sla_risk_observations
        WHERE fulfillment_order_id = '${m1Parcel}'::uuid
        ORDER BY created_at DESC
        LIMIT 1;
      `);
      expect(m1Obs).toHaveLength(1);
      // Must be EITHER pre-commit (PICKING, v1, picked_qty=0) OR post-commit (PICKED, v2, picked_qty=4), NEVER mixed!
      if (m1Obs[0]!.fulfillment_status === 'PICKING') {
        expect(m1Obs[0]!.fulfillment_version).toBe(1);
        expect(m1Obs[0]!.picked_qty).toBe(0);
      } else {
        expect(m1Obs[0]!.fulfillment_status).toBe('PICKED');
        expect(m1Obs[0]!.fulfillment_version).toBe(2);
        expect(m1Obs[0]!.picked_qty).toBe(4);
      }

      await workerMod.close();
      await apiMod.close();
    });
  },
);
