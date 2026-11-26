import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { FulfillmentSlaRiskBatchItemInput } from '@orca/shared';

import {
  parseFulfillmentSlaRiskArtifact,
  type CalibratedLogisticArtifact,
  type EmpiricalDurationArtifact,
} from './fulfillment-sla-risk-artifact';
import { FulfillmentSlaRiskProvider } from './fulfillment-sla-risk.provider';
import { scoreWithArtifact } from './fulfillment-sla-risk.scorer';

const GOLDEN_PATH = resolve(
  __dirname,
  '../../../../../../tools/fulfillment-sla-risk/golden-vectors.json',
);

interface GoldenFixture {
  readonly warehouseId: string;
  readonly otherWarehouseId: string;
  readonly empiricalArtifact: EmpiricalDurationArtifact;
  readonly logisticArtifact: CalibratedLogisticArtifact;
  readonly vectors: readonly {
    readonly name: string;
    readonly mode: 'EMPIRICAL_DURATION' | 'CALIBRATED_LOGISTIC';
    readonly input: FulfillmentSlaRiskBatchItemInput;
    readonly expected: Record<string, unknown>;
  }[];
}

function loadFixture(): GoldenFixture {
  return JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as GoldenFixture;
}

describe('FulfillmentSlaRiskProvider & scorer parity', () => {
  const fixture = loadFixture();
  let tempDir: string;
  let empiricalPath: string;
  let empiricalDigest: string;
  let logisticPath: string;
  let logisticDigest: string;
  let provider: FulfillmentSlaRiskProvider;

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'uc166-sla-risk-'));
    const empRaw = JSON.stringify(fixture.empiricalArtifact);
    empiricalPath = join(tempDir, 'empirical.json');
    writeFileSync(empiricalPath, empRaw, 'utf8');
    empiricalDigest = createHash('sha256').update(empRaw).digest('hex');

    const logRaw = JSON.stringify(fixture.logisticArtifact);
    logisticPath = join(tempDir, 'logistic.json');
    writeFileSync(logisticPath, logRaw, 'utf8');
    logisticDigest = createHash('sha256').update(logRaw).digest('hex');

    provider = new FulfillmentSlaRiskProvider();
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('validates artifacts and rejects digest mismatch, URLs, missing files and featureVersion drift', async () => {
    await expect(
      provider.verifyArtifact({
        source: 'EMPIRICAL_DURATION',
        artifactPath: empiricalPath,
        expectedDigest: empiricalDigest,
        featureVersion: 'v1',
      }),
    ).resolves.toEqual({
      valid: true,
      source: 'EMPIRICAL_DURATION',
      modelVersion: fixture.empiricalArtifact.modelVersion,
      digest: empiricalDigest,
    });

    await expect(
      provider.verifyArtifact({
        source: 'EMPIRICAL_DURATION',
        artifactPath: empiricalPath,
        expectedDigest: 'f'.repeat(64),
        featureVersion: 'v1',
      }),
    ).resolves.toEqual({ valid: false, reason: 'ARTIFACT_DIGEST_MISMATCH' });

    await expect(
      provider.verifyArtifact({
        source: 'CALIBRATED_LOGISTIC',
        artifactPath: 'https://evil.example.test/model.json',
        expectedDigest: logisticDigest,
        featureVersion: 'v1',
      }),
    ).resolves.toEqual({ valid: false, reason: 'ARTIFACT_PATH_INVALID' });

    await expect(
      provider.verifyArtifact({
        source: 'EMPIRICAL_DURATION',
        artifactPath: join(tempDir, 'does-not-exist.json'),
        expectedDigest: empiricalDigest,
        featureVersion: 'v1',
      }),
    ).resolves.toEqual({ valid: false, reason: 'ARTIFACT_FILE_UNREADABLE' });

    expect(
      parseFulfillmentSlaRiskArtifact({
        ...fixture.empiricalArtifact,
        featureVersion: 'v2',
      }),
    ).toBeNull();
  });

  it('matches empirical golden vector and suppresses load reason when cohort ignores load', async () => {
    const vec = fixture.vectors[0]!;
    const [output] = await provider.scoreBatch({
      featureVersion: 'v1',
      artifact: {
        source: 'EMPIRICAL_DURATION',
        artifactPath: empiricalPath,
        expectedDigest: empiricalDigest,
        featureVersion: 'v1',
      },
      items: [vec.input],
    });

    expect(output).toMatchObject({
      correlationId: vec.input.correlationId,
      outcome: 'SCORED',
      source: 'EMPIRICAL_DURATION',
      tier: 'HIGH',
      rankScore: 95,
      probability: null,
      recommendationCode: 'CHECK_PICK_SHORTAGE',
    });
    if (output?.outcome === 'SCORED') {
      expect(output.reasons.map((r) => r.code)).toEqual([
        'OPEN_PICK_SHORTAGE',
        'SHORT_TIME_TO_CUTOFF',
        'PICK_BACKLOG_HIGH',
      ]);
    }

    // Backed-off cohort (*|*|*) has distinguishesLoad=false -> never emits PICK_BACKLOG_HIGH.
    const backedOff = scoreWithArtifact(
      fixture.empiricalArtifact,
      empiricalDigest,
      {
        ...vec.input,
        stage: 'WAITING_PACK',
        features: {
          ...vec.input.features,
          stage: 'WAITING_PACK',
          hasOpenPickShort: false,
          stageOtherParcelsCount: 50,
        },
      },
    );
    expect(backedOff.outcome).toBe('SCORED');
    if (backedOff.outcome === 'SCORED') {
      expect(
        backedOff.reasons.some((r) => r.code === 'PICK_BACKLOG_HIGH'),
      ).toBe(false);
      expect(backedOff.recommendationCode).toBe('REVIEW_PACK_QUEUE');
    }
  });

  it('matches calibrated logistic probabilities within 1e-6 and hides uncalibrated bin %', async () => {
    const highVec = fixture.vectors[1]!;
    const midVec = fixture.vectors[2]!;

    const outputs = await provider.scoreBatch({
      featureVersion: 'v1',
      artifact: {
        source: 'CALIBRATED_LOGISTIC',
        artifactPath: logisticPath,
        expectedDigest: logisticDigest,
        featureVersion: 'v1',
      },
      items: [highVec.input, midVec.input],
    });

    const highOut = outputs[0]!;
    const midOut = outputs[1]!;

    expect(highOut.outcome).toBe('SCORED');
    if (highOut.outcome === 'SCORED') {
      expect(highOut.tier).toBe('HIGH');
      expect(highOut.probability).not.toBeNull();
      expect(
        Math.abs(
          (highOut.probability ?? 0) -
            Number(highVec.expected['expectedProbability']),
        ),
      ).toBeLessThanOrEqual(1e-6);
      expect(highOut.recommendationCode).toBe('CHECK_RESERVATION');
    }

    // Uncalibrated middle bin: keeps internal rankScore for sorting, suppresses displayed probability.
    expect(midOut.outcome).toBe('SCORED');
    if (midOut.outcome === 'SCORED') {
      expect(midOut.tier).toBe('MEDIUM');
      expect(midOut.probability).toBeNull();
      expect(midOut.rankScore).toBeGreaterThanOrEqual(0.4);
      expect(midOut.rankScore).toBeLessThanOrEqual(0.75);
      expect(midOut.recommendationCode).toBe('REVIEW_PICK_BACKLOG');
    }
  });

  it('marks out-of-scope warehouses/orderKinds and non-finite inputs as excluded', () => {
    const vec = fixture.vectors[1]!;
    expect(
      scoreWithArtifact(fixture.logisticArtifact, logisticDigest, {
        ...vec.input,
        warehouseId: fixture.otherWarehouseId,
      }),
    ).toEqual({
      correlationId: vec.input.correlationId,
      outcome: 'EXCLUDED',
      exclusionCode: 'OUT_OF_SCOPE',
    });

    expect(
      scoreWithArtifact(fixture.logisticArtifact, logisticDigest, {
        ...vec.input,
        orderKind: 'WITHDRAWAL',
      }),
    ).toEqual({
      correlationId: vec.input.correlationId,
      outcome: 'EXCLUDED',
      exclusionCode: 'OUT_OF_SCOPE',
    });

    expect(
      scoreWithArtifact(fixture.logisticArtifact, logisticDigest, {
        ...vec.input,
        features: { ...vec.input.features, timeRemainingMinutes: Number.NaN },
      }),
    ).toEqual({
      correlationId: vec.input.correlationId,
      outcome: 'EXCLUDED',
      exclusionCode: 'INSUFFICIENT_DATA',
    });
  });

  it('suppresses displayed probability when bin lacks holdout verification and enforces release decision binding (H2)', async () => {
    const highVec = fixture.vectors[1]!;
    const unverifiedArtifact: CalibratedLogisticArtifact = {
      ...fixture.logisticArtifact,
      calibratedBins: fixture.logisticArtifact.calibratedBins.map((b) => ({
        ...b,
        verifiedOnHoldout: false,
      })),
    };
    const scoredUnverified = scoreWithArtifact(
      unverifiedArtifact,
      logisticDigest,
      highVec.input,
    );
    expect(scoredUnverified.outcome).toBe('SCORED');
    if (scoredUnverified.outcome === 'SCORED') {
      expect(scoredUnverified.tier).toBe('HIGH');
      expect(scoredUnverified.probability).toBeNull();
    }

    const decisionPath = join(tempDir, 'release-decision.json');
    const decisionPayload = {
      schemaVersion: '1.0',
      warehouseId: fixture.warehouseId,
      warehouseTimeZone: 'Asia/Ho_Chi_Minh',
      source: 'CALIBRATED_LOGISTIC',
      modelVersion: fixture.logisticArtifact.modelVersion,
      artifactDigest: logisticDigest,
      datasetDigest: 'c'.repeat(64),
      evaluationReportSha256: 'd'.repeat(64),
      evaluatedAt: '2026-11-22T01:00:00.000Z',
      gatePassed: true,
      approvedProbabilityBins: fixture.logisticArtifact.calibratedBins,
    };
    const decisionRaw = JSON.stringify(decisionPayload);
    writeFileSync(decisionPath, decisionRaw, 'utf8');
    const decisionDigest = createHash('sha256')
      .update(decisionRaw)
      .digest('hex');

    await expect(
      provider.verifyArtifact({
        source: 'CALIBRATED_LOGISTIC',
        artifactPath: logisticPath,
        expectedDigest: logisticDigest,
        featureVersion: 'v1',
        warehouseId: fixture.warehouseId,
        releaseDecisionPath: decisionPath,
        releaseDecisionDigest: decisionDigest,
      }),
    ).resolves.toMatchObject({ valid: true, digest: logisticDigest });

    // Wrong warehouse in release decision is rejected.
    await expect(
      provider.verifyArtifact({
        source: 'CALIBRATED_LOGISTIC',
        artifactPath: logisticPath,
        expectedDigest: logisticDigest,
        featureVersion: 'v1',
        warehouseId: fixture.otherWarehouseId,
        releaseDecisionPath: decisionPath,
        releaseDecisionDigest: decisionDigest,
      }),
    ).resolves.toEqual({
      valid: false,
      reason: 'RELEASE_DECISION_WAREHOUSE_MISMATCH',
    });

    // gatePassed=false is rejected.
    const failedDecisionPath = join(tempDir, 'release-failed.json');
    writeFileSync(
      failedDecisionPath,
      JSON.stringify({ ...decisionPayload, gatePassed: false }),
      'utf8',
    );
    await expect(
      provider.verifyArtifact({
        source: 'CALIBRATED_LOGISTIC',
        artifactPath: logisticPath,
        expectedDigest: logisticDigest,
        featureVersion: 'v1',
        warehouseId: fixture.warehouseId,
        releaseDecisionPath: failedDecisionPath,
      }),
    ).resolves.toEqual({ valid: false, reason: 'RELEASE_GATE_NOT_PASSED' });

    // Phase A H2: requireReleaseDecision blocks unapproved/demo artifacts lacking a signed release decision.
    await expect(
      provider.verifyArtifact({
        source: 'CALIBRATED_LOGISTIC',
        artifactPath: logisticPath,
        expectedDigest: logisticDigest,
        featureVersion: 'v1',
        warehouseId: fixture.warehouseId,
        requireReleaseDecision: true,
      }),
    ).resolves.toEqual({ valid: false, reason: 'RELEASE_DECISION_REQUIRED' });

    await expect(
      provider.verifyArtifact({
        source: 'CALIBRATED_LOGISTIC',
        artifactPath: logisticPath,
        expectedDigest: logisticDigest,
        featureVersion: 'v1',
        warehouseId: fixture.warehouseId,
        releaseDecisionPath: decisionPath,
        requireReleaseDecision: true,
      }),
    ).resolves.toEqual({
      valid: false,
      reason: 'RELEASE_DECISION_DIGEST_REQUIRED',
    });

    await expect(
      provider.scoreBatch({
        featureVersion: 'v1',
        artifact: {
          source: 'CALIBRATED_LOGISTIC',
          artifactPath: logisticPath,
          expectedDigest: logisticDigest,
          featureVersion: 'v1',
          warehouseId: fixture.warehouseId,
          requireReleaseDecision: true,
        },
        items: [highVec.input],
      }),
    ).rejects.toThrow('RELEASE_DECISION_REQUIRED');

    // Release decision approvedProbabilityBins overrides artifact bins: unapproved bin hides % even if artifact claims calibrated.
    const noProbBinsDecisionPath = join(tempDir, 'release-no-prob-bins.json');
    const noProbBinsRaw = JSON.stringify({
      ...decisionPayload,
      approvedProbabilityBins: fixture.logisticArtifact.calibratedBins.map(
        (b) => ({
          ...b,
          calibrated: false,
          verifiedOnHoldout: false,
        }),
      ),
    });
    writeFileSync(noProbBinsDecisionPath, noProbBinsRaw, 'utf8');
    const noProbBinsDigest = createHash('sha256')
      .update(noProbBinsRaw)
      .digest('hex');

    const [suppressedByDecision] = await provider.scoreBatch({
      featureVersion: 'v1',
      artifact: {
        source: 'CALIBRATED_LOGISTIC',
        artifactPath: logisticPath,
        expectedDigest: logisticDigest,
        featureVersion: 'v1',
        warehouseId: fixture.warehouseId,
        releaseDecisionPath: noProbBinsDecisionPath,
        releaseDecisionDigest: noProbBinsDigest,
        requireReleaseDecision: true,
      },
      items: [highVec.input],
    });
    expect(suppressedByDecision?.outcome).toBe('SCORED');
    if (suppressedByDecision?.outcome === 'SCORED') {
      expect(suppressedByDecision.tier).toBe('HIGH');
      expect(suppressedByDecision.probability).toBeNull();
    }

    // Empirical baseline release decision is also strictly bound to warehouseId and digest.
    const empDecisionPath = join(tempDir, 'empirical-release.json');
    const empDecisionRaw = JSON.stringify({
      schemaVersion: '1.0',
      warehouseId: fixture.warehouseId,
      warehouseTimeZone: 'Asia/Ho_Chi_Minh',
      source: 'EMPIRICAL_DURATION',
      modelVersion: fixture.empiricalArtifact.modelVersion,
      artifactDigest: empiricalDigest,
      datasetDigest: 'e'.repeat(64),
      evaluationReportSha256: 'f'.repeat(64),
      evaluatedAt: '2026-11-22T01:00:00.000Z',
      gatePassed: true,
      approvedProbabilityBins: [],
    });
    writeFileSync(empDecisionPath, empDecisionRaw, 'utf8');
    const empDecisionDigest = createHash('sha256')
      .update(empDecisionRaw)
      .digest('hex');

    await expect(
      provider.verifyArtifact({
        source: 'EMPIRICAL_DURATION',
        artifactPath: empiricalPath,
        expectedDigest: empiricalDigest,
        featureVersion: 'v1',
        warehouseId: fixture.warehouseId,
        releaseDecisionPath: empDecisionPath,
        releaseDecisionDigest: empDecisionDigest,
        requireReleaseDecision: true,
      }),
    ).resolves.toMatchObject({
      valid: true,
      source: 'EMPIRICAL_DURATION',
      digest: empiricalDigest,
    });
  });

  it('always includes the action-driving blocker reason in logistic scoring and floors fractional remaining minutes', () => {
    const baseVec = fixture.vectors[1];
    expect(baseVec).toBeDefined();
    if (!baseVec) return;

    const scored = scoreWithArtifact(fixture.logisticArtifact, logisticDigest, {
      ...baseVec.input,
      features: {
        ...baseVec.input.features,
        timeRemainingMinutes: 25.96,
        stageAgeMinutes: 480,
        remainingPickQty: 15,
        stageOtherParcelsCount: 50,
        hasOpenPickShort: false,
        hasReservationIssue: true,
      },
    });

    expect(scored.outcome).toBe('SCORED');
    if (scored.outcome !== 'SCORED') return;
    expect(scored.recommendationCode).toBe('CHECK_RESERVATION');
    expect(scored.reasons[0]).toEqual({
      code: 'RESERVATION_ISSUE',
      evidence: { remainingPickQty: 15 },
    });
    expect(scored.reasons.length).toBeLessThanOrEqual(3);

    // When SHORT_TIME_TO_CUTOFF is a top logistic driver, fractional minutes are floored (25.96 -> 25).
    const timeDriven = scoreWithArtifact(
      fixture.logisticArtifact,
      logisticDigest,
      {
        ...baseVec.input,
        features: {
          ...baseVec.input.features,
          timeRemainingMinutes: 25.96,
          stageAgeMinutes: 40,
          remainingPickQty: 3,
          stageOtherParcelsCount: 15,
          warehouseTotalActiveCount: 40,
          hasOpenPickShort: false,
          hasReservationIssue: true,
        },
      },
    );
    expect(timeDriven.outcome).toBe('SCORED');
    if (timeDriven.outcome !== 'SCORED') return;
    expect(timeDriven.reasons[0]).toEqual({
      code: 'RESERVATION_ISSUE',
      evidence: { remainingPickQty: 3 },
    });
    expect(
      timeDriven.reasons.find((r) => r.code === 'SHORT_TIME_TO_CUTOFF'),
    ).toEqual({
      code: 'SHORT_TIME_TO_CUTOFF',
      evidence: { minutesRemaining: 25 },
    });

    const empVec = fixture.vectors[0];
    expect(empVec).toBeDefined();
    if (!empVec) return;
    const empScored = scoreWithArtifact(
      fixture.empiricalArtifact,
      empiricalDigest,
      {
        ...empVec.input,
        features: {
          ...empVec.input.features,
          timeRemainingMinutes: 25.96,
        },
      },
    );
    expect(empScored.outcome).toBe('SCORED');
    if (empScored.outcome !== 'SCORED') return;
    expect(
      empScored.reasons.find((r) => r.code === 'SHORT_TIME_TO_CUTOFF'),
    ).toMatchObject({
      code: 'SHORT_TIME_TO_CUTOFF',
      evidence: { minutesRemaining: 25 },
    });
  });

  it('supports multi-warehouse warehouseIds lists, wildcard (*) scope, and the bundled deployment model', async () => {
    const thirdWarehouseId = '00000000-0000-4000-8000-000000009999';
    const multiArtifact: CalibratedLogisticArtifact = {
      ...fixture.logisticArtifact,
      supportedWarehouses: [fixture.warehouseId, fixture.otherWarehouseId],
    };
    const multiArtifactRaw = JSON.stringify(multiArtifact);
    const multiArtifactPath = join(tempDir, 'logistic-multi.json');
    writeFileSync(multiArtifactPath, multiArtifactRaw, 'utf8');
    const multiArtifactDigest = createHash('sha256')
      .update(multiArtifactRaw)
      .digest('hex');

    const multiDecisionRaw = JSON.stringify({
      schemaVersion: '1.0',
      warehouseIds: [fixture.warehouseId, fixture.otherWarehouseId],
      warehouseTimeZone: 'Asia/Ho_Chi_Minh',
      source: 'CALIBRATED_LOGISTIC',
      modelVersion: multiArtifact.modelVersion,
      artifactDigest: multiArtifactDigest,
      datasetDigest: 'a'.repeat(64),
      evaluationReportSha256: 'b'.repeat(64),
      evaluatedAt: '2026-11-22T01:00:00.000Z',
      gatePassed: true,
      approvedProbabilityBins: multiArtifact.calibratedBins,
    });
    const multiDecisionPath = join(tempDir, 'release-multi.json');
    writeFileSync(multiDecisionPath, multiDecisionRaw, 'utf8');
    const multiDecisionDigest = createHash('sha256')
      .update(multiDecisionRaw)
      .digest('hex');

    for (const whId of [fixture.warehouseId, fixture.otherWarehouseId]) {
      await expect(
        provider.verifyArtifact({
          source: 'CALIBRATED_LOGISTIC',
          artifactPath: multiArtifactPath,
          expectedDigest: multiArtifactDigest,
          featureVersion: 'v1',
          warehouseId: whId,
          releaseDecisionPath: multiDecisionPath,
          releaseDecisionDigest: multiDecisionDigest,
          requireReleaseDecision: true,
        }),
      ).resolves.toMatchObject({ valid: true, digest: multiArtifactDigest });
    }

    await expect(
      provider.verifyArtifact({
        source: 'CALIBRATED_LOGISTIC',
        artifactPath: multiArtifactPath,
        expectedDigest: multiArtifactDigest,
        featureVersion: 'v1',
        warehouseId: thirdWarehouseId,
        releaseDecisionPath: multiDecisionPath,
        releaseDecisionDigest: multiDecisionDigest,
        requireReleaseDecision: true,
      }),
    ).resolves.toEqual({
      valid: false,
      reason: 'RELEASE_DECISION_WAREHOUSE_MISMATCH',
    });

    const bundledArtifactPath = resolve(
      __dirname,
      '../../../../../../infrastructure/models/uc166-logistic-v1.artifact.json',
    );
    const bundledDecisionPath = resolve(
      __dirname,
      '../../../../../../infrastructure/models/uc166-logistic-v1.release-decision.json',
    );
    const bundledArtifactDigest =
      'ec0254f6cd2d4e1376f11fb4073a6e55c9e080a036e020dba4d1549cee66e984';
    const bundledDecisionDigest =
      '16ff2c496751bde8d199627636d05603a68089983be163a577061d1e037db03a';

    for (const whId of [
      fixture.warehouseId,
      fixture.otherWarehouseId,
      thirdWarehouseId,
    ]) {
      await expect(
        provider.verifyArtifact({
          source: 'CALIBRATED_LOGISTIC',
          artifactPath: bundledArtifactPath,
          expectedDigest: bundledArtifactDigest,
          featureVersion: 'v1',
          warehouseId: whId,
          releaseDecisionPath: bundledDecisionPath,
          releaseDecisionDigest: bundledDecisionDigest,
          requireReleaseDecision: true,
        }),
      ).resolves.toMatchObject({
        valid: true,
        digest: bundledArtifactDigest,
        releaseDecisionDigest: bundledDecisionDigest,
      });

      const [scored] = await provider.scoreBatch({
        featureVersion: 'v1',
        artifact: {
          source: 'CALIBRATED_LOGISTIC',
          artifactPath: bundledArtifactPath,
          expectedDigest: bundledArtifactDigest,
          featureVersion: 'v1',
          warehouseId: whId,
          releaseDecisionPath: bundledDecisionPath,
          releaseDecisionDigest: bundledDecisionDigest,
          requireReleaseDecision: true,
        },
        items: [{ ...fixture.vectors[1]!.input, warehouseId: whId }],
      });
      expect(scored?.outcome).toBe('SCORED');
    }
  });
});
