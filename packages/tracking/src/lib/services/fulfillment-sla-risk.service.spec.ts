import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  FulfillmentSlaRiskExplanationModel,
  FulfillmentSlaRiskModel,
  type FulfillmentSlaRiskBatchRequest,
} from '@orca/shared';

import {
  FulfillmentSlaRiskExplanationQueryDto,
  FulfillmentSlaRiskExplanationRequestDto,
  FulfillmentSlaRiskQueryDto,
} from '../dto/fulfillment-sla-risk.dto';
import { FulfillmentSlaRiskService } from './fulfillment-sla-risk.service';

const WAREHOUSE_A = '00000000-0000-4000-8000-000000000401';
const WAREHOUSE_B = '00000000-0000-4000-8000-000000000402';
const WAREHOUSE_C = '00000000-0000-4000-8000-000000000403';
const RUN_ID = '00000000-0000-4000-8000-000000000901';
const RUN_ID_OLD = '00000000-0000-4000-8000-000000000900';
const PARCEL_1 = '00000000-0000-4000-8000-000000000701';
const LEASE_1 = '00000000-0000-4000-8000-000000000801';
const LEASE_2 = '00000000-0000-4000-8000-000000000802';
const DIGEST_PRIMARY = 'a'.repeat(64);
const DIGEST_BASELINE = 'b'.repeat(64);
const DECISION_DIGEST_PRIMARY = 'c'.repeat(64);
const DECISION_DIGEST_BASELINE = 'd'.repeat(64);
const WAVE_1 = '00000000-0000-4000-8000-000000001101';
const LINE_SHORT = '00000000-0000-4000-8000-000000002201';
const LINE_PROG = '00000000-0000-4000-8000-000000002202';
const EXC_1 = '00000000-0000-4000-8000-000000003301';

const managerContext: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000000-0000-4000-8000-000000000303',
  action: 'execution.read',
  warehouseId: WAREHOUSE_A,
};

function makeUnscoredRow(id = PARCEL_1) {
  return {
    fulfillment_order_id: id,
    stage: 'PICKING',
    order_kind: 'SALES',
    features: {
      stage: 'PICKING',
      orderKind: 'SALES',
      timeRemainingMinutes: 45,
      parcelAgeMinutes: 90,
      stageAgeMinutes: 40,
      distinctSkuCount: 2,
      totalItemQty: 4,
      totalAllocatedQty: 4,
      totalPickedQty: 1,
      remainingPickQty: 3,
      stageOtherParcelsCount: 12,
      warehouseTotalActiveCount: 30,
      warehouseBlockedCount: 1,
      handoversLast60mCount: 6,
      hasOpenPickShort: false,
      hasReservationIssue: false,
      isLabelVerifying: false,
      isDispatchFailed: false,
      isSplitParcel: false,
    },
    missing_mask: {
      deadlineAt: false,
      stageAgeMinutes: false,
      labelMilestoneExact: false,
      lotProgress: false,
      handoverThroughputWindow: false,
    },
  };
}

describe('FulfillmentSlaRiskService', () => {
  let settings: Record<string, string | undefined>;
  let queryRaw: jest.Mock;
  let withOrcaActor: jest.Mock;
  let withSystemJobContext: jest.Mock;
  let verifyArtifact: jest.Mock;
  let scoreBatch: jest.Mock;
  let explainEnabled: jest.Mock;
  let explainFingerprint: jest.Mock;
  let explainFn: jest.Mock;
  let service: FulfillmentSlaRiskService;

  beforeEach(() => {
    settings = {};
    queryRaw = jest.fn();
    const runner = async (...args: unknown[]): Promise<unknown> => {
      const work = args.find(
        (
          arg,
        ): arg is (tx: { $queryRaw: typeof queryRaw }) => Promise<unknown> =>
          typeof arg === 'function',
      );
      return work?.({ $queryRaw: queryRaw });
    };
    withOrcaActor = jest.fn(runner);
    withSystemJobContext = jest.fn(runner);
    verifyArtifact = jest.fn();
    scoreBatch = jest.fn();
    explainEnabled = jest.fn().mockReturnValue(false);
    explainFingerprint = jest
      .fn()
      .mockReturnValue('gemini/gemini-2.5-flash/uc166-explain-v1');
    explainFn = jest.fn();

    const prisma = {
      withOrcaActor,
      withSystemJobContext,
    } as unknown as PrismaService;
    const config = {
      get: (key: string) => settings[key],
    } as unknown as ConfigService;
    const model = {
      verifyArtifact,
      scoreBatch,
    } as unknown as FulfillmentSlaRiskModel;
    const explanationModel = {
      isEnabled: explainEnabled,
      modelFingerprint: explainFingerprint,
      explain: explainFn,
    } as unknown as FulfillmentSlaRiskExplanationModel;

    service = new FulfillmentSlaRiskService(
      prisma,
      config,
      model,
      explanationModel,
    );
  });

  describe('readRisks', () => {
    it('executes live SQL scope check even when mode is off and returns DISABLED', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'off';
      queryRaw.mockResolvedValueOnce([
        {
          result: {
            state: 'DISABLED',
            warehouseId: WAREHOUSE_A,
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
      ]);

      const dto = Object.assign(new FulfillmentSlaRiskQueryDto(), {
        warehouseId: WAREHOUSE_A,
        limit: 20,
      });
      await expect(
        service.readRisks(managerContext, dto),
      ).resolves.toMatchObject({
        state: 'DISABLED',
        warehouseId: WAREHOUSE_A,
        risks: [],
      });
      expect(withOrcaActor).toHaveBeenCalledTimes(1);
    });

    it('enforces pilot warehouse scope on serve by passing mode=off for out-of-pilot warehouses while still executing SQL RLS check (M2)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_B;
      queryRaw.mockResolvedValueOnce([
        {
          result: {
            state: 'DISABLED',
            warehouseId: WAREHOUSE_A,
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
      ]);

      const dto = Object.assign(new FulfillmentSlaRiskQueryDto(), {
        warehouseId: WAREHOUSE_A,
        limit: 20,
      });
      const res = await service.readRisks(managerContext, dto);
      expect(res.state).toBe('DISABLED');
      const sqlArg = queryRaw.mock.calls[0]?.[0] as { values?: unknown[] };
      expect(sqlArg?.values?.[3]).toBe('off');
    });

    it('H1: passes verified primary & fallback release decisions to SQL read_latest and passes empty list when approval is revoked/missing', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      settings['FULFILLMENT_SLA_RISK_SOURCE'] = 'CALIBRATED_LOGISTIC';
      settings['FULFILLMENT_SLA_RISK_ARTIFACT_PATH'] = '/srv/logistic.json';
      settings['FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST'] = DIGEST_PRIMARY;
      settings['FULFILLMENT_SLA_RISK_RELEASE_DECISION_PATH'] =
        '/srv/logistic-release.json';
      settings['FULFILLMENT_SLA_RISK_RELEASE_DECISION_DIGEST'] =
        DECISION_DIGEST_PRIMARY;
      settings['FULFILLMENT_SLA_RISK_BASELINE_PATH'] = '/srv/baseline.json';
      settings['FULFILLMENT_SLA_RISK_BASELINE_DIGEST'] = DIGEST_BASELINE;
      settings['FULFILLMENT_SLA_RISK_BASELINE_RELEASE_DECISION_PATH'] =
        '/srv/baseline-release.json';
      settings['FULFILLMENT_SLA_RISK_BASELINE_RELEASE_DECISION_DIGEST'] =
        DECISION_DIGEST_BASELINE;

      verifyArtifact
        .mockResolvedValueOnce({
          valid: true,
          source: 'CALIBRATED_LOGISTIC',
          modelVersion: 'log-v1',
          digest: DIGEST_PRIMARY,
          releaseDecisionDigest: DECISION_DIGEST_PRIMARY,
        })
        .mockResolvedValueOnce({
          valid: true,
          source: 'EMPIRICAL_DURATION',
          modelVersion: 'base-v1',
          digest: DIGEST_BASELINE,
          releaseDecisionDigest: DECISION_DIGEST_BASELINE,
        });
      queryRaw.mockResolvedValueOnce([
        {
          result: {
            state: 'WARMING_UP',
            warehouseId: WAREHOUSE_A,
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
      ]);

      const dto = Object.assign(new FulfillmentSlaRiskQueryDto(), {
        warehouseId: WAREHOUSE_A,
        limit: 20,
      });
      await service.readRisks(managerContext, dto);

      const approvedJson = JSON.parse(
        String(
          (queryRaw.mock.calls[0]?.[0] as { values?: unknown[] })?.values?.[4],
        ),
      );
      expect(approvedJson).toEqual([
        {
          source: 'CALIBRATED_LOGISTIC',
          artifactDigest: DIGEST_PRIMARY,
          releaseDecisionDigest: DECISION_DIGEST_PRIMARY,
        },
        {
          source: 'EMPIRICAL_DURATION',
          artifactDigest: DIGEST_BASELINE,
          releaseDecisionDigest: DECISION_DIGEST_BASELINE,
        },
      ]);
      expect(
        (queryRaw.mock.calls[0]?.[0] as { values?: unknown[] })?.values?.[5],
      ).toBeNull();

      // When both approvals are revoked -> passes [] so SQL fails closed to MODEL_UNAVAILABLE!
      verifyArtifact
        .mockResolvedValueOnce({
          valid: false,
          reason: 'RELEASE_GATE_NOT_PASSED',
        })
        .mockResolvedValueOnce({
          valid: false,
          reason: 'RELEASE_DECISION_UNREADABLE',
        });
      queryRaw.mockResolvedValueOnce([
        {
          result: {
            state: 'MODEL_UNAVAILABLE',
            warehouseId: WAREHOUSE_A,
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
      ]);
      const revoked = await service.readRisks(managerContext, dto);
      expect(revoked.state).toBe('MODEL_UNAVAILABLE');
      const revokedJson = JSON.parse(
        String(
          (queryRaw.mock.calls[1]?.[0] as { values?: unknown[] })?.values?.[4],
        ),
      );
      expect(revokedJson).toEqual([]);

      verifyArtifact
        .mockResolvedValueOnce({
          valid: true,
          artifactDigest: DIGEST_PRIMARY,
          releaseDecisionDigest: DECISION_DIGEST_PRIMARY,
        })
        .mockResolvedValueOnce({ valid: false, reason: 'NOT_PRESENT' });
      queryRaw.mockResolvedValueOnce([
        {
          result: {
            state: 'READY',
            warehouseId: WAREHOUSE_A,
            warehouseTimeZone: 'Asia/Ho_Chi_Minh',
            asOf: '2026-11-22T09:00:00.000Z',
            validUntil: '2026-11-22T09:10:00.000Z',
            source: 'CALIBRATED_LOGISTIC',
            modelVersion: 'logit-v1',
            coverage: {
              eligible: 0,
              scored: 0,
              missingCalendar: 0,
              unsupported: 0,
              blocked: 0,
              insufficientData: 0,
              activeOver30Days: 0,
              invalidatedSinceAsOf: 0,
            },
            summary: {
              validTotal: 0,
              highCount: 0,
              mediumCount: 0,
              lowCount: 0,
              topHighStage: null,
              topHighStageCount: 0,
            },
            hasMore: false,
            risks: [],
          },
        },
      ]);
      const sellerDto = Object.assign(new FulfillmentSlaRiskQueryDto(), {
        warehouseId: WAREHOUSE_A,
        limit: 20,
        sellerId: '00000000-0000-4000-8000-000000000999',
      });
      await service.readRisks(managerContext, sellerDto);
      expect(
        (queryRaw.mock.calls[2]?.[0] as { values?: unknown[] })?.values?.[5],
      ).toBe('00000000-0000-4000-8000-000000000999');
    });

    it('maps PostgreSQL 42501 authorization error to AUTH.FORBIDDEN', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      queryRaw.mockRejectedValueOnce(
        Object.assign(
          new Error('Assigned Warehouse Manager authority is required'),
          {
            code: '42501',
          },
        ),
      );

      const dto = Object.assign(new FulfillmentSlaRiskQueryDto(), {
        warehouseId: WAREHOUSE_A,
        limit: 20,
      });
      await expect(
        service.readRisks(managerContext, dto),
      ).rejects.toMatchObject({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
      });
    });

    it('propagates database unavailability instead of converting failures to an empty list', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      queryRaw.mockRejectedValueOnce(new Error('DB connection lost'));

      const dto = Object.assign(new FulfillmentSlaRiskQueryDto(), {
        warehouseId: WAREHOUSE_A,
        limit: 20,
      });
      await expect(service.readRisks(managerContext, dto)).rejects.toThrow(
        'DB connection lost',
      );
    });
  });

  describe('runTick and worker scoring protocol', () => {
    it('does nothing when FULFILLMENT_SLA_RISK_MODE is off', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'off';
      await service.runTick(new Date('2026-11-22T09:00:00Z'));
      expect(withSystemJobContext).not.toHaveBeenCalled();
      expect(verifyArtifact).not.toHaveBeenCalled();
    });

    it('discovers zero warehouses when pilot list is empty and ALL_WAREHOUSES is not explicitly enabled (M2)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'shadow';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = '';
      await service.runTick(new Date('2026-11-22T09:00:00Z'));
      expect(withSystemJobContext).not.toHaveBeenCalled();
    });

    it('supports shadow capture-only mode without configured artifacts and uses RepeatableRead for capture (M1)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'shadow';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      queryRaw
        .mockResolvedValueOnce([{ id: WAREHOUSE_A }]) // discover
        .mockResolvedValueOnce([
          { res: { claimed: false, retired: false, reason: 'NONE_EXPIRED' } },
        ]) // reclaim
        .mockResolvedValueOnce([
          {
            res: {
              claimed: true,
              reusedSnapshot: false,
              runId: RUN_ID,
              warehouseId: WAREHOUSE_A,
              scoringEpoch: 1,
              source: 'SHADOW_CAPTURE',
              leaseToken: LEASE_1,
              expectedCount: 2,
            },
          },
        ]) // capture
        .mockResolvedValueOnce([
          { res: { runId: RUN_ID, state: 'COMPLETE', scoredCount: 0 } },
        ]) // finalize
        .mockResolvedValueOnce([]); // purge

      await service.runTick(new Date('2026-11-22T09:00:00Z'));

      expect(scoreBatch).not.toHaveBeenCalled();
      const captureCall = withSystemJobContext.mock.calls.find(
        (c) => c[3]?.jobId === 'sla-risk-capture',
      );
      expect(captureCall?.[3]?.isolationLevel).toBe(
        Prisma.TransactionIsolationLevel.RepeatableRead,
      );
    });

    it('reclaims expired CAPTURED runs from an earlier bucket before capturing the new bucket (H4)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      settings['FULFILLMENT_SLA_RISK_SOURCE'] = 'EMPIRICAL_DURATION';
      settings['FULFILLMENT_SLA_RISK_ARTIFACT_PATH'] = '/srv/baseline.json';
      settings['FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST'] = DIGEST_BASELINE;
      verifyArtifact.mockResolvedValue({
        valid: true,
        source: 'EMPIRICAL_DURATION',
        modelVersion: 'base-v1',
        digest: DIGEST_BASELINE,
        releaseDecisionDigest: DECISION_DIGEST_BASELINE,
      });

      queryRaw
        .mockResolvedValueOnce([{ id: WAREHOUSE_A }]) // discover
        .mockResolvedValueOnce([
          {
            res: {
              claimed: true,
              retired: false,
              reusedSnapshot: true,
              runId: RUN_ID_OLD,
              warehouseId: WAREHOUSE_A,
              asOf: '2026-11-22T08:55:00.000Z',
              scoringEpoch: 1,
              source: 'EMPIRICAL_DURATION',
              modelVersion: 'base-v1',
              artifactDigest: DIGEST_BASELINE,
              approvedForServe: true,
              releaseDecisionDigest: DECISION_DIGEST_BASELINE,
              leaseToken: LEASE_1,
              expectedCount: 1,
            },
          },
        ]) // reclaim old run
        .mockResolvedValueOnce([makeUnscoredRow()]) // batch for old run
        .mockResolvedValueOnce([{ updated: 1 }]) // write old run
        .mockResolvedValueOnce([]) // done old run
        .mockResolvedValueOnce([
          { res: { runId: RUN_ID_OLD, state: 'COMPLETE', scoredCount: 1 } },
        ]) // finalize old run
        .mockResolvedValueOnce([
          { res: { claimed: false, retired: false, reason: 'NONE_EXPIRED' } },
        ]) // reclaim loop ends
        .mockResolvedValueOnce([
          {
            res: { claimed: false, reason: 'ALREADY_FINALIZED', runId: RUN_ID },
          },
        ]) // current bucket capture
        .mockResolvedValueOnce([]); // purge

      scoreBatch.mockImplementationOnce(
        async (req: FulfillmentSlaRiskBatchRequest) => [
          {
            correlationId: req.items[0]!.correlationId,
            outcome: 'SCORED',
            source: 'EMPIRICAL_DURATION',
            modelVersion: 'base-v1',
            artifactDigest: DIGEST_BASELINE,
            tier: 'HIGH',
            rankScore: 40,
            probability: null,
            reasons: [
              {
                code: 'SHORT_TIME_TO_CUTOFF',
                evidence: {
                  minutesRemaining: 45,
                  p50Minutes: 60,
                  p80Minutes: 85,
                },
              },
            ],
            recommendationCode: 'REVIEW_PICK_BACKLOG',
            policyVersion: 'v1',
          },
        ],
      );

      await service.runTick(new Date('2026-11-22T09:00:00Z'));

      expect(scoreBatch).toHaveBeenCalledTimes(1);
      const finalizeOldCall = withSystemJobContext.mock.calls.find(
        (c) =>
          c[1] === 'fulfillment_sla_risk.update' && c[3]?.jobId === RUN_ID_OLD,
      );
      expect(finalizeOldCall).toBeDefined();
    });

    it('processes all 3+ pilot warehouses within a single tick to preserve TTL (H4)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'shadow';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] =
        `${WAREHOUSE_A},${WAREHOUSE_B},${WAREHOUSE_C}`;
      queryRaw
        .mockResolvedValueOnce([
          { id: WAREHOUSE_A },
          { id: WAREHOUSE_B },
          { id: WAREHOUSE_C },
        ]) // discover all 3
        .mockResolvedValueOnce([
          { res: { claimed: false, retired: false, reason: 'NONE_EXPIRED' } },
        ])
        .mockResolvedValueOnce([
          { res: { claimed: false, reason: 'ALREADY_FINALIZED' } },
        ])
        .mockResolvedValueOnce([
          { res: { claimed: false, retired: false, reason: 'NONE_EXPIRED' } },
        ])
        .mockResolvedValueOnce([
          { res: { claimed: false, reason: 'ALREADY_FINALIZED' } },
        ])
        .mockResolvedValueOnce([
          { res: { claimed: false, retired: false, reason: 'NONE_EXPIRED' } },
        ])
        .mockResolvedValueOnce([
          { res: { claimed: false, reason: 'ALREADY_FINALIZED' } },
        ])
        .mockResolvedValueOnce([]); // purge

      await service.runTick(new Date('2026-11-22T09:00:00Z'));

      const captureCalls = withSystemJobContext.mock.calls.filter(
        (c) => c[3]?.jobId === 'sla-risk-capture',
      );
      expect(captureCalls).toHaveLength(3);
    });

    it('falls back to configured baseline when primary artifact env is missing in serve mode (H5)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      settings['FULFILLMENT_SLA_RISK_SOURCE'] = 'CALIBRATED_LOGISTIC';
      // Primary artifact path/digest intentionally omitted; baseline is configured!
      settings['FULFILLMENT_SLA_RISK_BASELINE_PATH'] = '/srv/baseline.json';
      settings['FULFILLMENT_SLA_RISK_BASELINE_DIGEST'] = DIGEST_BASELINE;
      verifyArtifact.mockResolvedValue({
        valid: true,
        source: 'EMPIRICAL_DURATION',
        modelVersion: 'base-v1',
        digest: DIGEST_BASELINE,
      });

      queryRaw
        .mockResolvedValueOnce([{ id: WAREHOUSE_A }]) // discover
        .mockResolvedValueOnce([
          { res: { claimed: false, retired: false, reason: 'NONE_EXPIRED' } },
        ]) // reclaim
        .mockResolvedValueOnce([
          {
            res: {
              claimed: true,
              reusedSnapshot: false,
              runId: RUN_ID,
              warehouseId: WAREHOUSE_A,
              scoringEpoch: 1,
              source: 'EMPIRICAL_DURATION',
              modelVersion: 'base-v1',
              artifactDigest: DIGEST_BASELINE,
              leaseToken: LEASE_1,
              expectedCount: 1,
            },
          },
        ]) // capture
        .mockResolvedValueOnce([makeUnscoredRow()])
        .mockResolvedValueOnce([{ updated: 1 }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { res: { runId: RUN_ID, state: 'COMPLETE', scoredCount: 1 } },
        ])
        .mockResolvedValueOnce([]);

      scoreBatch.mockImplementationOnce(
        async (req: FulfillmentSlaRiskBatchRequest) => [
          {
            correlationId: req.items[0]!.correlationId,
            outcome: 'SCORED',
            source: 'EMPIRICAL_DURATION',
            modelVersion: 'base-v1',
            artifactDigest: DIGEST_BASELINE,
            tier: 'MEDIUM',
            rankScore: 15,
            probability: null,
            reasons: [
              {
                code: 'SHORT_TIME_TO_CUTOFF',
                evidence: {
                  minutesRemaining: 45,
                  p50Minutes: 30,
                  p80Minutes: 60,
                },
              },
            ],
            recommendationCode: 'REVIEW_PICK_BACKLOG',
            policyVersion: 'v1',
          },
        ],
      );

      await service.runTick(new Date('2026-11-22T09:00:00Z'));
      expect(scoreBatch).toHaveBeenCalledTimes(1);
      expect(scoreBatch.mock.calls[0]?.[0]?.artifact?.source).toBe(
        'EMPIRICAL_DURATION',
      );
    });

    it('resets epoch atomically to baseline when primary scoring fails and never mixes sources', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      settings['FULFILLMENT_SLA_RISK_SOURCE'] = 'CALIBRATED_LOGISTIC';
      settings['FULFILLMENT_SLA_RISK_ARTIFACT_PATH'] = '/srv/logistic.json';
      settings['FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST'] = DIGEST_PRIMARY;
      settings['FULFILLMENT_SLA_RISK_BASELINE_PATH'] = '/srv/baseline.json';
      settings['FULFILLMENT_SLA_RISK_BASELINE_DIGEST'] = DIGEST_BASELINE;

      verifyArtifact.mockImplementation(
        async (ref: { artifactPath: string }) => {
          if (ref.artifactPath === '/srv/logistic.json') {
            return {
              valid: true,
              source: 'CALIBRATED_LOGISTIC',
              modelVersion: 'log-v1',
              digest: DIGEST_PRIMARY,
            };
          }
          return {
            valid: true,
            source: 'EMPIRICAL_DURATION',
            modelVersion: 'base-v1',
            digest: DIGEST_BASELINE,
          };
        },
      );

      queryRaw
        .mockResolvedValueOnce([{ id: WAREHOUSE_A }]) // discover
        .mockResolvedValueOnce([
          { res: { claimed: false, retired: false, reason: 'NONE_EXPIRED' } },
        ]) // reclaim
        .mockResolvedValueOnce([
          {
            res: {
              claimed: true,
              reusedSnapshot: false,
              runId: RUN_ID,
              warehouseId: WAREHOUSE_A,
              scoringEpoch: 1,
              source: 'CALIBRATED_LOGISTIC',
              modelVersion: 'log-v1',
              artifactDigest: DIGEST_PRIMARY,
              leaseToken: LEASE_1,
              expectedCount: 1,
            },
          },
        ]) // capture
        .mockResolvedValueOnce([makeUnscoredRow()]) // batch 1 (epoch 1)
        .mockResolvedValueOnce([
          { res: { scoringEpoch: 2, leaseToken: LEASE_2 } },
        ]) // reset epoch
        .mockResolvedValueOnce([makeUnscoredRow()]) // batch 1 (epoch 2)
        .mockResolvedValueOnce([{ updated: 1 }]) // write scores
        .mockResolvedValueOnce([]) // empty batch -> done
        .mockResolvedValueOnce([
          { res: { runId: RUN_ID, state: 'COMPLETE', scoredCount: 1 } },
        ]) // finalize
        .mockResolvedValueOnce([]); // purge

      scoreBatch.mockImplementationOnce(
        async (req: FulfillmentSlaRiskBatchRequest) => [
          {
            correlationId: req.items[0]!.correlationId,
            outcome: 'SCORED',
            source: 'CALIBRATED_LOGISTIC',
            modelVersion: 'log-v1',
            artifactDigest: DIGEST_PRIMARY,
            tier: 'HIGH',
            rankScore: Number.NaN,
            probability: 0.9,
            reasons: [
              {
                code: 'SHORT_TIME_TO_CUTOFF',
                evidence: { minutesRemaining: 30 },
              },
            ],
            recommendationCode: 'REVIEW_PICK_BACKLOG',
            policyVersion: 'v1',
          },
        ],
      );
      scoreBatch.mockImplementationOnce(
        async (req: FulfillmentSlaRiskBatchRequest) => [
          {
            correlationId: req.items[0]!.correlationId,
            outcome: 'SCORED',
            source: 'EMPIRICAL_DURATION',
            modelVersion: 'base-v1',
            artifactDigest: DIGEST_BASELINE,
            tier: 'HIGH',
            rankScore: 40,
            probability: null,
            reasons: [
              {
                code: 'SHORT_TIME_TO_CUTOFF',
                evidence: {
                  minutesRemaining: 45,
                  p50Minutes: 60,
                  p80Minutes: 85,
                },
              },
            ],
            recommendationCode: 'REVIEW_PICK_BACKLOG',
            policyVersion: 'v1',
          },
        ],
      );

      await service.runTick(new Date('2026-11-22T09:00:00Z'));

      expect(scoreBatch).toHaveBeenCalledTimes(2);
      const finalizeCall = withSystemJobContext.mock.calls.find(
        (c) =>
          c[1] === 'fulfillment_sla_risk.update' &&
          c[3]?.jobId === RUN_ID &&
          c === withSystemJobContext.mock.calls.at(-2),
      );
      expect(finalizeCall).toBeDefined();
    });

    it('marks run FAILED when both primary and baseline artifacts are unusable in serve mode', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      settings['FULFILLMENT_SLA_RISK_ARTIFACT_PATH'] = '/srv/missing.json';
      settings['FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST'] = DIGEST_PRIMARY;
      verifyArtifact.mockResolvedValue({
        valid: false,
        reason: 'ARTIFACT_FILE_UNREADABLE',
      });
      queryRaw
        .mockResolvedValueOnce([{ id: WAREHOUSE_A }]) // discover
        .mockResolvedValueOnce([
          { res: { claimed: false, retired: false, reason: 'NONE_EXPIRED' } },
        ]) // reclaim
        .mockResolvedValueOnce([
          {
            res: {
              claimed: true,
              runId: RUN_ID,
              warehouseId: WAREHOUSE_A,
              scoringEpoch: 1,
              leaseToken: LEASE_1,
            },
          },
        ]) // capture
        .mockResolvedValueOnce([
          {
            res: {
              runId: RUN_ID,
              state: 'FAILED',
              errorCode: 'MODEL_ARTIFACT_UNAVAILABLE',
            },
          },
        ]) // finalize FAILED
        .mockResolvedValueOnce([]); // purge

      await service.runTick(new Date('2026-11-22T09:00:00Z'));
      expect(scoreBatch).not.toHaveBeenCalled();
    });

    it('requires warehouse-bound release decision on both primary and fallback in serve mode (H2)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      settings['FULFILLMENT_SLA_RISK_SOURCE'] = 'CALIBRATED_LOGISTIC';
      settings['FULFILLMENT_SLA_RISK_ARTIFACT_PATH'] = '/srv/logistic.json';
      settings['FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST'] = DIGEST_PRIMARY;
      settings['FULFILLMENT_SLA_RISK_BASELINE_PATH'] = '/srv/baseline.json';
      settings['FULFILLMENT_SLA_RISK_BASELINE_DIGEST'] = DIGEST_BASELINE;
      settings['FULFILLMENT_SLA_RISK_BASELINE_RELEASE_DECISION_PATH'] =
        '/srv/baseline-release.json';
      settings['FULFILLMENT_SLA_RISK_BASELINE_RELEASE_DECISION_DIGEST'] =
        'c'.repeat(64);

      verifyArtifact.mockImplementation(
        async (ref: {
          artifactPath: string;
          releaseDecisionPath?: string;
          requireReleaseDecision?: boolean;
        }) => {
          expect(ref.requireReleaseDecision).toBe(true);
          if (!ref.releaseDecisionPath) {
            return { valid: false, reason: 'RELEASE_DECISION_REQUIRED' };
          }
          return {
            valid: true,
            source: 'EMPIRICAL_DURATION',
            modelVersion: 'base-v1',
            digest: DIGEST_BASELINE,
          };
        },
      );

      queryRaw
        .mockResolvedValueOnce([{ id: WAREHOUSE_A }])
        .mockResolvedValueOnce([
          { res: { claimed: false, retired: false, reason: 'NONE_EXPIRED' } },
        ])
        .mockResolvedValueOnce([
          { res: { claimed: false, reason: 'ALREADY_FINALIZED' } },
        ])
        .mockResolvedValueOnce([]);

      await service.runTick(new Date('2026-11-22T09:00:00Z'));

      expect(verifyArtifact).toHaveBeenCalledTimes(2);
      expect(verifyArtifact).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          artifactPath: '/srv/logistic.json',
          warehouseId: WAREHOUSE_A,
          requireReleaseDecision: true,
        }),
      );
      expect(verifyArtifact).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          artifactPath: '/srv/baseline.json',
          warehouseId: WAREHOUSE_A,
          releaseDecisionPath: '/srv/baseline-release.json',
          releaseDecisionDigest: 'c'.repeat(64),
          requireReleaseDecision: true,
        }),
      );
    });
  });

  describe('explainRisk (Phase C grounded Gemini synthesis)', () => {
    const PARCEL_2 = '00000000-0000-4000-8000-000000000702';
    const FUTURE_VALID = new Date(Date.now() + 600_000).toISOString();
    const FUTURE_DEADLINE = new Date(Date.now() + 3_600_000).toISOString();
    const AS_OF = new Date(Date.now() - 60_000).toISOString();

    function readyView(
      risksOverride?: unknown[],
      asOfOverride = AS_OF,
    ): Record<string, unknown> {
      return {
        state: 'READY',
        warehouseId: WAREHOUSE_A,
        warehouseTimeZone: 'Asia/Ho_Chi_Minh',
        asOf: asOfOverride,
        validUntil: FUTURE_VALID,
        source: 'EMPIRICAL_DURATION',
        modelVersion: 'base-v1',
        coverage: {
          eligible: 2,
          scored: 2,
          missingCalendar: 0,
          unsupported: 0,
          blocked: 0,
          insufficientData: 0,
          activeOver30Days: 0,
          invalidatedSinceAsOf: 0,
        },
        summary: {
          validTotal: 2,
          highCount: 2,
          mediumCount: 0,
          lowCount: 0,
          topHighStage: 'PICKING',
          topHighStageCount: 2,
        },
        hasMore: false,
        risks: risksOverride ?? [
          {
            fulfillmentOrderId: PARCEL_1,
            orderCode: 'SAME-ORD-01',
            parcelNo: 1,
            stage: 'PICKING',
            deadlineAt: FUTURE_DEADLINE,
            tier: 'HIGH',
            probability: null,
            reasons: [
              { code: 'OPEN_PICK_SHORTAGE', evidence: { remainingPickQty: 3 } },
              {
                code: 'SHORT_TIME_TO_CUTOFF',
                evidence: {
                  minutesRemaining: 22,
                  p50Minutes: 35,
                  p80Minutes: 55,
                },
              },
              {
                code: 'PICK_BACKLOG_HIGH',
                evidence: {
                  stageOtherParcelsCount: 12,
                  warehouseTotalActiveCount: 30,
                },
              },
            ],
            recommendationCode: 'CHECK_PICK_SHORTAGE',
          },
          {
            fulfillmentOrderId: PARCEL_2,
            orderCode: 'SAME-ORD-01',
            parcelNo: 2,
            stage: 'WAITING_PACK',
            deadlineAt: FUTURE_DEADLINE,
            tier: 'HIGH',
            probability: null,
            reasons: [
              {
                code: 'SHORT_TIME_TO_CUTOFF',
                evidence: { minutesRemaining: 25 },
              },
            ],
            recommendationCode: 'REVIEW_PACK_QUEUE',
          },
        ],
      };
    }

    const queryDto = Object.assign(
      new FulfillmentSlaRiskExplanationQueryDto(),
      { warehouseId: WAREHOUSE_A },
    );
    const bodyDto = Object.assign(
      new FulfillmentSlaRiskExplanationRequestDto(),
      { asOf: AS_OF, locale: 'vi' as const },
    );

    const twoCandidateTargets = () => ({
      eligible: true,
      fulfillmentStatus: 'PICKING',
      fulfillmentVersion: 2,
      activeWaveId: WAVE_1,
      activeWaveCode: 'PW-001',
      activeWaveStatus: 'IN_PROGRESS',
      shortageLines: [
        {
          lineId: LINE_SHORT,
          waveId: WAVE_1,
          waveCode: 'PW-001',
          waveStatus: 'IN_PROGRESS',
          exceptionId: EXC_1,
          binCode: 'A-01-01',
          sku: 'SKU-1',
          allocatedQty: 2,
          pickedQty: 1,
          remainingQty: 1,
        },
      ],
      unblockedPickLines: [
        {
          lineId: LINE_PROG,
          waveId: WAVE_1,
          waveCode: 'PW-001',
          waveStatus: 'IN_PROGRESS',
          binCode: 'A-01-02',
          sku: 'SKU-2',
          allocatedQty: 8,
          pickedQty: 2,
          remainingQty: 6,
        },
      ],
      allRemainingBlockedByShortage: false,
    });

    const shortageOnlyTargets = () => ({
      eligible: true,
      fulfillmentStatus: 'PICKING',
      fulfillmentVersion: 2,
      activeWaveId: WAVE_1,
      activeWaveCode: 'PW-001',
      activeWaveStatus: 'EXCEPTION',
      shortageLines: [
        {
          lineId: LINE_SHORT,
          waveId: WAVE_1,
          waveCode: 'PW-001',
          waveStatus: 'EXCEPTION',
          exceptionId: EXC_1,
          binCode: 'A-01-01',
          sku: 'SKU-1',
          allocatedQty: 3,
          pickedQty: 0,
          remainingQty: 3,
        },
      ],
      unblockedPickLines: [],
      allRemainingBlockedByShortage: true,
    });

    it('short-circuits to TEMPLATE when flag is off, and invokes Gemini with token-structured advicePattern across all stages and tiers when flag is on', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;

      // 1. Flag off on 2-candidate PICKING parcel -> TEMPLATE with verified target, 0 calls.
      explainEnabled.mockReturnValue(false);
      queryRaw
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: twoCandidateTargets() }]);
      const resDisabled = await service.explainRisk(
        managerContext,
        PARCEL_1,
        queryDto,
        bodyDto,
      );
      expect(resDisabled.source).toBe('TEMPLATE');
      expect(resDisabled.advicePattern).toBeNull();
      expect(resDisabled.candidateAction).toBe('VIEW_OPEN_SHORTAGE');
      expect(resDisabled.candidatesCount).toBe(2);
      expect(resDisabled.target).toEqual({
        kind: 'picking_shortage_line',
        waveId: WAVE_1,
        waveCode: 'PW-001',
        lineId: LINE_SHORT,
        exceptionId: EXC_1,
      });
      expect(explainFn).not.toHaveBeenCalled();

      // 2. Flag on, shortage-only single-candidate parcel -> invokes Gemini and returns validated advicePattern!
      explainEnabled.mockReturnValue(true);
      queryRaw
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: shortageOnlyTargets() }])
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: shortageOnlyTargets() }]);
      explainFn.mockResolvedValueOnce({
        candidateId: 'C1',
        factIds: ['OPEN_PICK_SHORTAGE', 'TIME_REMAINING'],
        explanationTemplateId: 'SHORTAGE_WITH_TIME_PRESSURE',
        recommendationCode: 'CHECK_PICK_SHORTAGE',
        advicePattern: 'Bạn nên {{action}} trước. {{reason}}',
      });
      const resAllBlocked = await service.explainRisk(
        managerContext,
        PARCEL_1,
        queryDto,
        bodyDto,
      );
      expect(resAllBlocked.source).toBe('GEMINI');
      expect(resAllBlocked.advicePattern).toBe(
        'Bạn nên {{action}} trước. {{reason}}',
      );
      expect(resAllBlocked.candidateAction).toBe('VIEW_OPEN_SHORTAGE');
      expect(resAllBlocked.candidatesCount).toBe(1);
      expect(explainFn).toHaveBeenCalledTimes(1);

      // 3. Flag on, non-picking parcel (PARCEL_2 WAITING_PACK) -> invokes Gemini and preserves verified packing target!
      queryRaw
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: readyView() }]);
      explainFn.mockResolvedValueOnce({
        candidateId: 'C1',
        factIds: ['TIME_REMAINING'],
        explanationTemplateId: 'PACK_TIME_ONLY',
        recommendationCode: 'REVIEW_PACK_QUEUE',
        advicePattern: '{{reason}} Bạn có thể {{action}} để kiểm tra.',
      });
      const resSingle = await service.explainRisk(
        managerContext,
        PARCEL_2,
        queryDto,
        bodyDto,
      );
      expect(resSingle.source).toBe('GEMINI');
      expect(resSingle.advicePattern).toBe(
        '{{reason}} Bạn có thể {{action}} để kiểm tra.',
      );
      expect(resSingle.fulfillmentOrderId).toBe(PARCEL_2);
      expect(resSingle.recommendationCode).toBe('REVIEW_PACK_QUEUE');
      expect(resSingle.target).toEqual({
        kind: 'packing_parcel',
        fulfillmentOrderId: PARCEL_2,
      });
      expect(explainFn).toHaveBeenCalledTimes(2);
    });

    it('coalesces concurrent 2-candidate requests, allows Gemini to choose non-default C2 with verified target, caches, and re-verifies live state after I/O', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      explainEnabled.mockReturnValue(true);

      let resolveProvider!: (val: unknown) => void;
      explainFn.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveProvider = resolve;
          }),
      );

      // 2 concurrent callers -> route by SQL function name so parallel microtasks stay deterministic;
      // Gemini is invoked ONLY ONCE!
      queryRaw.mockImplementation(
        async (sqlObj: { strings?: readonly string[] }) => {
          const text = (sqlObj?.strings ?? []).join(' ');
          if (text.includes('orca_sla_risk_read_picking_targets')) {
            return [{ result: twoCandidateTargets() }];
          }
          return [{ result: readyView() }];
        },
      );

      const p1 = service.explainRisk(
        managerContext,
        PARCEL_1,
        queryDto,
        bodyDto,
      );
      const p2 = service.explainRisk(
        managerContext,
        PARCEL_1,
        queryDto,
        bodyDto,
      );

      await new Promise((r) => setTimeout(r, 10));
      expect(explainFn).toHaveBeenCalledTimes(1);

      resolveProvider({
        candidateId: 'C2',
        factIds: ['PICK_REMAINING', 'TIME_REMAINING'],
        explanationTemplateId: 'PICK_REMAINING_WORKLOAD',
        recommendationCode: 'REVIEW_PICK_BACKLOG',
        advicePattern: 'Bạn nên {{action}} trước. {{reason}}',
      });

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.source).toBe('GEMINI');
      expect(r2.source).toBe('GEMINI');
      expect(r1.advicePattern).toBe('Bạn nên {{action}} trước. {{reason}}');
      expect(explainFn.mock.calls[0]?.[0]).not.toHaveProperty(
        'liveMinutesRemaining',
      );
      expect(r1.candidateAction).toBe('CHECK_PICK_PROGRESS');
      expect(r1.recommendationCode).toBe('REVIEW_PICK_BACKLOG');
      expect(r1.explanationTemplateId).toBe('PICK_REMAINING_WORKLOAD');
      expect(r1.target).toEqual({
        kind: 'picking_progress_line',
        waveId: WAVE_1,
        waveCode: 'PW-001',
        lineId: LINE_PROG,
      });
      expect(r1.facts.map((f) => f.factId)).toEqual([
        'PICK_REMAINING',
        'TIME_REMAINING',
      ]);

      // Third call hits bounded cache after live auth + target pre-check with 0 extra provider calls!
      const r3 = await service.explainRisk(
        managerContext,
        PARCEL_1,
        queryDto,
        bodyDto,
      );
      expect(r3.source).toBe('GEMINI');
      expect(r3.candidateAction).toBe('CHECK_PICK_PROGRESS');
      expect(explainFn).toHaveBeenCalledTimes(1);

      // Explicit regenerate=true bypasses cache, forwards server-validated avoidAdvicePattern,
      // and updates the cache with the fresh phrasing.
      queryRaw
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: twoCandidateTargets() }])
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: twoCandidateTargets() }]);
      explainFn.mockResolvedValueOnce({
        candidateId: 'C2',
        factIds: ['PICK_REMAINING', 'TIME_REMAINING'],
        explanationTemplateId: 'PICK_REMAINING_WORKLOAD',
        recommendationCode: 'REVIEW_PICK_BACKLOG',
        advicePattern: '{{reason}} Bạn ưu tiên {{action}} sớm nhé.',
      });
      const r4 = await service.explainRisk(
        managerContext,
        PARCEL_1,
        queryDto,
        Object.assign(new FulfillmentSlaRiskExplanationRequestDto(), {
          asOf: AS_OF,
          locale: 'vi',
          regenerate: true,
        }),
      );
      expect(r4.source).toBe('GEMINI');
      expect(r4.advicePattern).toBe(
        '{{reason}} Bạn ưu tiên {{action}} sớm nhé.',
      );
      expect(explainFn).toHaveBeenCalledTimes(2);
      expect(explainFn).toHaveBeenLastCalledWith(
        expect.objectContaining({
          regenerate: true,
        }),
      );
    });

    it('invalidates Gemini selection and falls back to live target when unblocked line disappears during I/O', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      explainEnabled.mockReturnValue(true);

      // Before I/O: 2 candidates; After I/O: unblocked line was picked, only shortage remains!
      queryRaw
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: twoCandidateTargets() }])
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: shortageOnlyTargets() }]);

      explainFn.mockResolvedValueOnce({
        candidateId: 'C2',
        factIds: ['PICK_REMAINING', 'TIME_REMAINING'],
        explanationTemplateId: 'PICK_REMAINING_WORKLOAD',
        recommendationCode: 'REVIEW_PICK_BACKLOG',
      });

      const res = await service.explainRisk(
        managerContext,
        PARCEL_1,
        queryDto,
        { asOf: AS_OF, locale: 'en' },
      );
      expect(res.source).toBe('TEMPLATE');
      expect(res.candidateAction).toBe('VIEW_OPEN_SHORTAGE');
      expect(res.target).toEqual({
        kind: 'picking_shortage_line',
        waveId: WAVE_1,
        waveCode: 'PW-001',
        lineId: LINE_SHORT,
        exceptionId: EXC_1,
      });
    });

    it('returns 409 on stale asOf, 404 when parcel unavailable, and 403 when permission revoked mid-request', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      explainEnabled.mockReturnValue(true);

      const newerAsOf = new Date(Date.now() - 5_000).toISOString();
      queryRaw.mockResolvedValueOnce([
        { result: readyView(undefined, newerAsOf) },
      ]);
      await expect(
        service.explainRisk(managerContext, PARCEL_1, queryDto, bodyDto),
      ).rejects.toMatchObject({
        category: 'CONFLICT',
        code: 'SLA_RISK.SNAPSHOT_SUPERSEDED',
      });

      queryRaw.mockResolvedValueOnce([{ result: readyView([]) }]);
      await expect(
        service.explainRisk(managerContext, PARCEL_1, queryDto, bodyDto),
      ).rejects.toMatchObject({
        category: 'NOT_FOUND',
        code: 'SLA_RISK.PARCEL_UNAVAILABLE',
      });

      // Permission revoked while awaiting Gemini -> post-I/O check rejects with 403!
      queryRaw
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: twoCandidateTargets() }])
        .mockRejectedValueOnce(
          Object.assign(
            new Error('Assigned Warehouse Manager authority is required'),
            { code: '42501' },
          ),
        );
      explainFn.mockResolvedValueOnce({
        candidateId: 'C1',
        factIds: ['OPEN_PICK_SHORTAGE', 'TIME_REMAINING'],
        explanationTemplateId: 'SHORTAGE_WITH_TIME_PRESSURE',
        recommendationCode: 'CHECK_PICK_SHORTAGE',
      });
      await expect(
        service.explainRisk(managerContext, PARCEL_1, queryDto, {
          asOf: AS_OF,
          locale: 'en',
        }),
      ).rejects.toMatchObject({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
      });
    });

    it('falls back cleanly to TEMPLATE when provider returns null or invalid output', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      explainEnabled.mockReturnValue(true);

      queryRaw
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: twoCandidateTargets() }])
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: twoCandidateTargets() }]);
      explainFn.mockResolvedValueOnce({
        candidateId: 'C1',
        factIds: ['UNKNOWN_FACT'],
        explanationTemplateId: 'SHORTAGE_WITH_TIME_PRESSURE',
        recommendationCode: 'CHECK_PICK_SHORTAGE',
      });

      const res = await service.explainRisk(
        managerContext,
        PARCEL_1,
        queryDto,
        { asOf: AS_OF, locale: 'en' },
      );
      expect(res.source).toBe('TEMPLATE');
      expect(res.candidateAction).toBe('VIEW_OPEN_SHORTAGE');
      expect(res.recommendationCode).toBe('CHECK_PICK_SHORTAGE');
      expect(res.facts.length).toBeGreaterThanOrEqual(1);
    });

    it('returns 404 unavailable when live picking projection marks parcel eligible=false (H3)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      explainEnabled.mockReturnValue(true);

      queryRaw
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([
          {
            result: {
              eligible: false,
              fulfillmentStatus: 'HANDED_OVER',
              fulfillmentVersion: 5,
              activeWaveId: null,
              activeWaveCode: null,
              activeWaveStatus: null,
              shortageLines: [],
              unblockedPickLines: [],
              allRemainingBlockedByShortage: false,
            },
          },
        ]);

      await expect(
        service.explainRisk(managerContext, PARCEL_1, queryDto, bodyDto),
      ).rejects.toMatchObject({
        category: 'NOT_FOUND',
        code: 'SLA_RISK.PARCEL_UNAVAILABLE',
      });
      expect(explainFn).not.toHaveBeenCalled();
    });

    it('strips stale OPEN_PICK_SHORTAGE fact and uses neutral wave target when shortage closed while parcel stays eligible (H3)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      explainEnabled.mockReturnValue(true);
      const closedShortageTargets = {
        eligible: true,
        fulfillmentStatus: 'PICKING',
        fulfillmentVersion: 3,
        activeWaveId: WAVE_1,
        activeWaveCode: 'PW-001',
        activeWaveStatus: 'IN_PROGRESS',
        shortageLines: [],
        unblockedPickLines: [],
        allRemainingBlockedByShortage: false,
      };

      queryRaw
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: closedShortageTargets }])
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: closedShortageTargets }]);
      explainFn.mockResolvedValueOnce(null);

      const res = await service.explainRisk(
        managerContext,
        PARCEL_1,
        queryDto,
        bodyDto,
      );
      expect(res.source).toBe('TEMPLATE');
      expect(res.advicePattern).toBeNull();
      expect(res.candidateAction).toBe('CHECK_PICK_PROGRESS');
      expect(res.recommendationCode).toBe('REVIEW_PICK_BACKLOG');
      expect(res.target).toEqual({
        kind: 'picking_wave',
        waveId: WAVE_1,
        waveCode: 'PW-001',
      });
      expect(res.facts.some((f) => f.factId === 'OPEN_PICK_SHORTAGE')).toBe(
        false,
      );
    });

    it('rejects Gemini selection and falls back to TEMPLATE when target line UUID or remaining quantity changes during I/O with same actionType (M7)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      explainEnabled.mockReturnValue(true);

      const LINE_PROG_NEW = '00000000-0000-4000-8000-000000000999';
      const baseTargets = twoCandidateTargets();
      const firstUnblocked = baseTargets.unblockedPickLines[0];
      if (!firstUnblocked) throw new Error('Expected unblocked pick line');
      const afterTargetsChanged = {
        ...baseTargets,
        unblockedPickLines: [
          {
            ...firstUnblocked,
            lineId: LINE_PROG_NEW,
            remainingQty: 2,
          },
        ],
      };

      queryRaw
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: twoCandidateTargets() }])
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockResolvedValueOnce([{ result: afterTargetsChanged }]);

      explainFn.mockResolvedValueOnce({
        candidateId: 'C2',
        factIds: ['PICK_REMAINING', 'TIME_REMAINING'],
        explanationTemplateId: 'PICK_REMAINING_WORKLOAD',
        recommendationCode: 'REVIEW_PICK_BACKLOG',
      });

      const res = await service.explainRisk(
        managerContext,
        PARCEL_1,
        queryDto,
        { asOf: AS_OF, locale: 'en' },
      );
      expect(res.source).toBe('TEMPLATE');
      expect(res.candidateAction).toBe('VIEW_OPEN_SHORTAGE');
      expect(res.recommendationCode).toBe('CHECK_PICK_SHORTAGE');
    });

    it('omits target and targetStateToken on GET by default for backward compatibility and includes both when includeTargets=true (Low-2 + Medium #3)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      const withTargetView = {
        ...readyView(),
        risks: [
          {
            ...(readyView()['risks'] as Record<string, unknown>[])[0],
            target: {
              kind: 'picking_shortage_line',
              waveId: WAVE_1,
              waveCode: 'PW-001',
              lineId: LINE_SHORT,
              exceptionId: EXC_1,
            },
            targetStateToken: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
          },
        ],
      };

      queryRaw.mockResolvedValueOnce([{ result: withTargetView }]);
      const legacyRes = await service.readRisks(managerContext, {
        warehouseId: WAREHOUSE_A,
        limit: 20,
      });
      expect(legacyRes.risks[0]).not.toHaveProperty('target');
      expect(legacyRes.risks[0]).not.toHaveProperty('targetStateToken');

      queryRaw.mockResolvedValueOnce([{ result: withTargetView }]);
      const optInRes = await service.readRisks(managerContext, {
        warehouseId: WAREHOUSE_A,
        limit: 20,
        includeTargets: true,
      });
      expect(optInRes.risks[0]?.target).toEqual({
        kind: 'picking_shortage_line',
        waveId: WAVE_1,
        waveCode: 'PW-001',
        lineId: LINE_SHORT,
        exceptionId: EXC_1,
      });
      expect(optInRes.risks[0]?.targetStateToken).toBe(
        'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
      );
    });

    it('fails closed with 503 when live picking target read errors instead of reconstructing from stale snapshot reasons (Medium #1)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      explainEnabled.mockReturnValue(true);

      queryRaw
        .mockResolvedValueOnce([{ result: readyView() }])
        .mockRejectedValueOnce(new Error('transient DB timeout'));

      await expect(
        service.explainRisk(managerContext, PARCEL_1, queryDto, bodyDto),
      ).rejects.toMatchObject({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'SLA_RISK.TARGET_READ_UNAVAILABLE',
      });
      expect(explainFn).not.toHaveBeenCalled();
    });

    it('rejects with 409 when fulfillmentVersion drifts between score read and target read and strips fulfillmentVersion from public GET (Medium #1)', async () => {
      settings['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
      settings['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] = WAREHOUSE_A;
      explainEnabled.mockReturnValue(true);

      const versionedRisks = [
        {
          ...(readyView()['risks'] as Record<string, unknown>[])[0],
          fulfillmentVersion: 2,
        },
      ];
      // Public GET strips internal fulfillmentVersion
      queryRaw.mockResolvedValueOnce([{ result: readyView(versionedRisks) }]);
      const publicGet = await service.readRisks(managerContext, {
        warehouseId: WAREHOUSE_A,
        limit: 20,
      });
      expect(publicGet.risks[0]).not.toHaveProperty('fulfillmentVersion');

      // Explain rejects with 409 when live target read observes version 3 vs score projection version 2
      queryRaw
        .mockResolvedValueOnce([{ result: readyView(versionedRisks) }])
        .mockResolvedValueOnce([
          {
            result: {
              ...twoCandidateTargets(),
              fulfillmentVersion: 3,
            },
          },
        ]);

      await expect(
        service.explainRisk(managerContext, PARCEL_1, queryDto, bodyDto),
      ).rejects.toMatchObject({
        category: 'CONFLICT',
        code: 'SLA_RISK.SNAPSHOT_SUPERSEDED',
      });
      expect(explainFn).not.toHaveBeenCalled();
    });
  });
});
