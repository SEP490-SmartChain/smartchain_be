import {
  FULFILLMENT_SLA_RISK_ORDER_KINDS,
  FULFILLMENT_SLA_RISK_POLICY_VERSION,
  FULFILLMENT_SLA_RISK_STAGES,
  type FulfillmentSlaRiskBatchItemInput,
  type FulfillmentSlaRiskBatchItemOutput,
  type FulfillmentSlaRiskFeatureVectorV1,
  type FulfillmentSlaRiskReason,
  type FulfillmentSlaRiskRecommendationCode,
  type FulfillmentSlaRiskTier,
} from '@orca/shared';

import type {
  CalibratedLogisticArtifact,
  CalibratedProbabilityBin,
  EmpiricalCohortStats,
  EmpiricalDurationArtifact,
  FulfillmentSlaRiskArtifact,
  NumericTransform,
} from './fulfillment-sla-risk-artifact';

const MAX_REASONS = 3;

const NUMERIC_FEATURE_NAMES = [
  'timeRemainingMinutes',
  'parcelAgeMinutes',
  'stageAgeMinutes',
  'distinctSkuCount',
  'totalItemQty',
  'totalAllocatedQty',
  'totalPickedQty',
  'remainingPickQty',
  'stageOtherParcelsCount',
  'warehouseTotalActiveCount',
  'warehouseBlockedCount',
  'handoversLast60mCount',
] as const;

type NumericFeatureName = (typeof NUMERIC_FEATURE_NAMES)[number];

type ReasonGroup =
  | 'TIME_TO_CUTOFF'
  | 'STAGE_AGE'
  | 'STAGE_LOAD'
  | 'WORKLOAD_SIZE'
  | 'WAREHOUSE_CONGESTION'
  | 'PICK_SHORT'
  | 'RESERVATION'
  | 'LABEL_VERIFY'
  | 'DISPATCH_FAIL';

function isFinitePositive(value: number | null): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isFiniteNonNegative(value: number | null): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function selectRecommendationCode(
  item: FulfillmentSlaRiskBatchItemInput,
): FulfillmentSlaRiskRecommendationCode {
  const f = item.features;
  if (f.hasOpenPickShort) return 'CHECK_PICK_SHORTAGE';
  if (f.hasReservationIssue) return 'CHECK_RESERVATION';
  if (f.isDispatchFailed) return 'CHECK_DISPATCH_FAILURE';
  if (f.isLabelVerifying) return 'CHECK_LABEL_VERIFICATION';
  switch (item.stage) {
    case 'WAITING_PICK':
    case 'PICKING':
      return 'REVIEW_PICK_BACKLOG';
    case 'WAITING_PACK':
    case 'WAITING_LABEL':
      return 'REVIEW_PACK_QUEUE';
    case 'WAITING_HANDOVER':
      return 'REVIEW_HANDOVER_QUEUE';
  }
}

function assignBin(value: number | null, edges: readonly number[]): string {
  if (value === null || !Number.isFinite(value) || value < 0) return 'M';
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i];
    if (edge !== undefined && value < edge) return String(i);
  }
  return String(edges.length);
}

function isWarehouseSupported(
  supportedWarehouses: readonly string[],
  warehouseId: string,
): boolean {
  const normalized = warehouseId.toLowerCase();
  return supportedWarehouses.some(
    (entry) => entry === '*' || entry.toLowerCase() === normalized,
  );
}

function resolveEmpiricalCohort(
  artifact: EmpiricalDurationArtifact,
  item: FulfillmentSlaRiskBatchItemInput,
  ageBin: string,
  loadBin: string,
  qtyBin: string,
): { readonly key: string; readonly stats: EmpiricalCohortStats } | null {
  const bases = [
    `${item.warehouseId}|${item.stage}|${item.orderKind}`,
    ...(artifact.supportedWarehouses.includes('*')
      ? [`*|${item.stage}|${item.orderKind}`]
      : []),
  ];
  for (const base of bases) {
    const candidates = [
      `${base}|${ageBin}|${loadBin}|${qtyBin}`,
      `${base}|${ageBin}|${loadBin}|*`,
      `${base}|${ageBin}|*|*`,
      `${base}|*|*|*`,
    ];
    for (const key of candidates) {
      const stats = artifact.cohorts[key];
      if (stats && stats.distinctParcels >= artifact.minCohortSamples) {
        return { key, stats };
      }
    }
  }
  return null;
}

function roundedInt(value: number): number {
  return Math.max(0, Math.round(value));
}

function flooredInt(value: number): number {
  return Math.max(0, Math.floor(value));
}

function buildPrimaryBlockerReason(
  item: FulfillmentSlaRiskBatchItemInput,
): FulfillmentSlaRiskReason | null {
  const f = item.features;
  if (f.hasOpenPickShort && isFiniteNonNegative(f.remainingPickQty)) {
    return {
      code: 'OPEN_PICK_SHORTAGE',
      evidence: { remainingPickQty: roundedInt(f.remainingPickQty) },
    };
  }
  if (f.hasReservationIssue && isFiniteNonNegative(f.remainingPickQty)) {
    return {
      code: 'RESERVATION_ISSUE',
      evidence: { remainingPickQty: roundedInt(f.remainingPickQty) },
    };
  }
  if (f.isDispatchFailed && isFiniteNonNegative(f.stageAgeMinutes)) {
    return {
      code: 'DISPATCH_FAILURE',
      evidence: { stageAgeMinutes: roundedInt(f.stageAgeMinutes) },
    };
  }
  if (
    item.stage === 'WAITING_LABEL' &&
    f.isLabelVerifying &&
    isFiniteNonNegative(f.stageAgeMinutes)
  ) {
    return {
      code: 'WAITING_FOR_LABEL',
      evidence: {
        stageAgeMinutes: roundedInt(f.stageAgeMinutes),
        isLabelVerifying: true,
      },
    };
  }
  return null;
}

function scoreEmpiricalDuration(
  artifact: EmpiricalDurationArtifact,
  artifactDigest: string,
  item: FulfillmentSlaRiskBatchItemInput,
): FulfillmentSlaRiskBatchItemOutput {
  if (
    !isWarehouseSupported(artifact.supportedWarehouses, item.warehouseId) ||
    !artifact.supportedOrderKinds.includes(item.orderKind)
  ) {
    return {
      correlationId: item.correlationId,
      outcome: 'EXCLUDED',
      exclusionCode: 'OUT_OF_SCOPE',
    };
  }
  const f = item.features;
  if (!isFinitePositive(f.timeRemainingMinutes)) {
    return {
      correlationId: item.correlationId,
      outcome: 'EXCLUDED',
      exclusionCode: 'INSUFFICIENT_DATA',
    };
  }
  const ageBin = assignBin(
    f.stageAgeMinutes,
    artifact.binEdges.stageAgeMinutes,
  );
  const loadBin = assignBin(
    f.stageOtherParcelsCount,
    artifact.binEdges.stageOtherParcelsCount,
  );
  const qtyBin = assignBin(
    f.remainingPickQty ?? f.totalItemQty,
    artifact.binEdges.remainingPickQty,
  );
  const matched = resolveEmpiricalCohort(
    artifact,
    item,
    ageBin,
    loadBin,
    qtyBin,
  );
  if (!matched) {
    return {
      correlationId: item.correlationId,
      outcome: 'EXCLUDED',
      exclusionCode: 'INSUFFICIENT_DATA',
    };
  }

  const { p50Minutes, p80Minutes, distinguishesLoad } = matched.stats;
  const remaining = f.timeRemainingMinutes;
  const tier: FulfillmentSlaRiskTier =
    remaining < p50Minutes ? 'HIGH' : remaining < p80Minutes ? 'MEDIUM' : 'LOW';
  const rankScore = p80Minutes - remaining;
  if (!Number.isFinite(rankScore)) {
    return {
      correlationId: item.correlationId,
      outcome: 'EXCLUDED',
      exclusionCode: 'INSUFFICIENT_DATA',
    };
  }

  const reasons: FulfillmentSlaRiskReason[] = [];
  const primaryBlocker = buildPrimaryBlockerReason(item);
  if (primaryBlocker) {
    reasons.push(primaryBlocker);
  }

  reasons.push({
    code:
      remaining < p80Minutes
        ? 'SHORT_TIME_TO_CUTOFF'
        : 'COHORT_DURATION_PRESSURE',
    evidence: {
      minutesRemaining: flooredInt(remaining),
      p50Minutes: roundedInt(p50Minutes),
      p80Minutes: roundedInt(p80Minutes),
    },
  });

  const highestLoadThreshold =
    artifact.binEdges.stageOtherParcelsCount.at(-1) ?? Number.POSITIVE_INFINITY;
  const keyParts = matched.key.split('|');
  const cohortLoadWildcard = keyParts[4] === '*';
  if (
    !cohortLoadWildcard &&
    distinguishesLoad &&
    isFiniteNonNegative(f.stageOtherParcelsCount) &&
    f.stageOtherParcelsCount >= highestLoadThreshold &&
    isFiniteNonNegative(f.warehouseTotalActiveCount)
  ) {
    reasons.push({
      code: 'PICK_BACKLOG_HIGH',
      evidence: {
        stageOtherParcelsCount: roundedInt(f.stageOtherParcelsCount),
        warehouseTotalActiveCount: roundedInt(f.warehouseTotalActiveCount),
      },
    });
  } else if (
    (item.stage === 'WAITING_PICK' || item.stage === 'PICKING') &&
    isFinitePositive(f.remainingPickQty) &&
    isFiniteNonNegative(f.distinctSkuCount)
  ) {
    reasons.push({
      code: 'PICK_REMAINING',
      evidence: {
        remainingPickQty: roundedInt(f.remainingPickQty),
        distinctSkuCount: roundedInt(f.distinctSkuCount),
      },
    });
  }

  return {
    correlationId: item.correlationId,
    outcome: 'SCORED',
    source: 'EMPIRICAL_DURATION',
    modelVersion: artifact.modelVersion,
    artifactDigest,
    tier,
    rankScore,
    probability: null,
    reasons: reasons.slice(0, MAX_REASONS),
    recommendationCode: selectRecommendationCode(item),
    policyVersion: FULFILLMENT_SLA_RISK_POLICY_VERSION,
  };
}

function stableSigmoid(x: number): number {
  if (x >= 0) {
    return 1 / (1 + Math.exp(-x));
  }
  const ex = Math.exp(x);
  return ex / (1 + ex);
}

function transformNumeric(value: number | null, tr: NumericTransform): number {
  const raw = value !== null && Number.isFinite(value) ? value : tr.imputeValue;
  const clipped = Math.min(tr.clipMax, Math.max(tr.clipMin, raw));
  return (clipped - tr.mean) / tr.std;
}

function buildLogisticFeatureMap(
  artifact: CalibratedLogisticArtifact,
  item: FulfillmentSlaRiskBatchItemInput,
): Record<string, number> {
  const f = item.features;
  const m = item.missingMask;
  const rawNums: Record<NumericFeatureName, number | null> = {
    timeRemainingMinutes: f.timeRemainingMinutes,
    parcelAgeMinutes: f.parcelAgeMinutes,
    stageAgeMinutes: f.stageAgeMinutes,
    distinctSkuCount: f.distinctSkuCount,
    totalItemQty: f.totalItemQty,
    totalAllocatedQty: f.totalAllocatedQty,
    totalPickedQty: f.totalPickedQty,
    remainingPickQty: f.remainingPickQty,
    stageOtherParcelsCount: f.stageOtherParcelsCount,
    warehouseTotalActiveCount: f.warehouseTotalActiveCount,
    warehouseBlockedCount: f.warehouseBlockedCount,
    handoversLast60mCount: f.handoversLast60mCount,
  };

  const out: Record<string, number> = {};
  for (const name of NUMERIC_FEATURE_NAMES) {
    const tr = artifact.numericTransforms[name];
    out[name] = tr ? transformNumeric(rawNums[name], tr) : 0;
  }

  out['hasOpenPickShort'] = f.hasOpenPickShort ? 1 : 0;
  out['hasReservationIssue'] = f.hasReservationIssue ? 1 : 0;
  out['isLabelVerifying'] = f.isLabelVerifying ? 1 : 0;
  out['isDispatchFailed'] = f.isDispatchFailed ? 1 : 0;
  out['isSplitParcel'] = f.isSplitParcel ? 1 : 0;
  out['missing_stageAgeMinutes'] = m.stageAgeMinutes ? 1 : 0;
  out['missing_labelMilestoneExact'] = m.labelMilestoneExact ? 1 : 0;
  out['missing_lotProgress'] = m.lotProgress ? 1 : 0;
  out['missing_handoverThroughputWindow'] = m.handoverThroughputWindow ? 1 : 0;

  for (const stage of FULFILLMENT_SLA_RISK_STAGES) {
    const ind = item.stage === stage ? 1 : 0;
    out[`stage_${stage}`] = ind;
    out[`stage_${stage}__x__timeRemainingMinutes`] =
      ind * (out['timeRemainingMinutes'] ?? 0);
    out[`stage_${stage}__x__stageOtherParcelsCount`] =
      ind * (out['stageOtherParcelsCount'] ?? 0);
  }
  for (const kind of FULFILLMENT_SLA_RISK_ORDER_KINDS) {
    out[`kind_${kind}`] = item.orderKind === kind ? 1 : 0;
  }
  return out;
}

function featureToReasonGroup(featureName: string): ReasonGroup | null {
  if (
    featureName === 'timeRemainingMinutes' ||
    featureName.endsWith('__x__timeRemainingMinutes')
  ) {
    return 'TIME_TO_CUTOFF';
  }
  if (
    featureName === 'stageAgeMinutes' ||
    featureName === 'missing_stageAgeMinutes'
  ) {
    return 'STAGE_AGE';
  }
  if (
    featureName === 'stageOtherParcelsCount' ||
    featureName.endsWith('__x__stageOtherParcelsCount')
  ) {
    return 'STAGE_LOAD';
  }
  if (
    featureName === 'distinctSkuCount' ||
    featureName === 'totalItemQty' ||
    featureName === 'totalAllocatedQty' ||
    featureName === 'totalPickedQty' ||
    featureName === 'remainingPickQty' ||
    featureName === 'missing_lotProgress'
  ) {
    return 'WORKLOAD_SIZE';
  }
  if (
    featureName === 'warehouseTotalActiveCount' ||
    featureName === 'warehouseBlockedCount' ||
    featureName === 'handoversLast60mCount' ||
    featureName === 'missing_handoverThroughputWindow'
  ) {
    return 'WAREHOUSE_CONGESTION';
  }
  if (featureName === 'hasOpenPickShort') return 'PICK_SHORT';
  if (featureName === 'hasReservationIssue') return 'RESERVATION';
  if (
    featureName === 'isLabelVerifying' ||
    featureName === 'missing_labelMilestoneExact'
  ) {
    return 'LABEL_VERIFY';
  }
  if (featureName === 'isDispatchFailed') return 'DISPATCH_FAIL';
  return null;
}

function buildLogisticReason(
  group: ReasonGroup,
  item: FulfillmentSlaRiskBatchItemInput,
): FulfillmentSlaRiskReason | null {
  const f: FulfillmentSlaRiskFeatureVectorV1 = item.features;
  switch (group) {
    case 'PICK_SHORT':
      return f.hasOpenPickShort && isFiniteNonNegative(f.remainingPickQty)
        ? {
            code: 'OPEN_PICK_SHORTAGE',
            evidence: { remainingPickQty: roundedInt(f.remainingPickQty) },
          }
        : null;
    case 'RESERVATION':
      return f.hasReservationIssue && isFiniteNonNegative(f.remainingPickQty)
        ? {
            code: 'RESERVATION_ISSUE',
            evidence: { remainingPickQty: roundedInt(f.remainingPickQty) },
          }
        : null;
    case 'DISPATCH_FAIL':
      return f.isDispatchFailed && isFiniteNonNegative(f.stageAgeMinutes)
        ? {
            code: 'DISPATCH_FAILURE',
            evidence: { stageAgeMinutes: roundedInt(f.stageAgeMinutes) },
          }
        : null;
    case 'LABEL_VERIFY':
      return item.stage === 'WAITING_LABEL' &&
        (f.isLabelVerifying || item.missingMask.labelMilestoneExact) &&
        isFiniteNonNegative(f.stageAgeMinutes)
        ? {
            code: 'WAITING_FOR_LABEL',
            evidence: {
              stageAgeMinutes: roundedInt(f.stageAgeMinutes),
              isLabelVerifying: f.isLabelVerifying,
            },
          }
        : null;
    case 'TIME_TO_CUTOFF':
      return isFinitePositive(f.timeRemainingMinutes)
        ? {
            code: 'SHORT_TIME_TO_CUTOFF',
            evidence: { minutesRemaining: flooredInt(f.timeRemainingMinutes) },
          }
        : null;
    case 'STAGE_AGE':
      return isFiniteNonNegative(f.stageAgeMinutes)
        ? {
            code: 'STAGE_AGE_ELEVATED',
            evidence: {
              stageAgeMinutes: roundedInt(f.stageAgeMinutes),
              stage: item.stage,
            },
          }
        : null;
    case 'STAGE_LOAD':
      return isFinitePositive(f.stageOtherParcelsCount) &&
        isFiniteNonNegative(f.warehouseTotalActiveCount)
        ? {
            code: 'PICK_BACKLOG_HIGH',
            evidence: {
              stageOtherParcelsCount: roundedInt(f.stageOtherParcelsCount),
              warehouseTotalActiveCount: roundedInt(
                f.warehouseTotalActiveCount,
              ),
            },
          }
        : null;
    case 'WORKLOAD_SIZE':
      return isFinitePositive(f.remainingPickQty) &&
        isFiniteNonNegative(f.distinctSkuCount)
        ? {
            code: 'PICK_REMAINING',
            evidence: {
              remainingPickQty: roundedInt(f.remainingPickQty),
              distinctSkuCount: roundedInt(f.distinctSkuCount),
            },
          }
        : null;
    case 'WAREHOUSE_CONGESTION':
      return isFinitePositive(f.warehouseTotalActiveCount) &&
        isFiniteNonNegative(f.handoversLast60mCount)
        ? {
            code: 'WAREHOUSE_CONGESTION',
            evidence: {
              warehouseTotalActiveCount: roundedInt(
                f.warehouseTotalActiveCount,
              ),
              handoversLast60mCount: roundedInt(f.handoversLast60mCount),
            },
          }
        : null;
  }
}

function scoreCalibratedLogistic(
  artifact: CalibratedLogisticArtifact,
  artifactDigest: string,
  item: FulfillmentSlaRiskBatchItemInput,
  approvedBinsOverride?: readonly CalibratedProbabilityBin[],
): FulfillmentSlaRiskBatchItemOutput {
  if (
    !isWarehouseSupported(artifact.supportedWarehouses, item.warehouseId) ||
    !artifact.supportedOrderKinds.includes(item.orderKind)
  ) {
    return {
      correlationId: item.correlationId,
      outcome: 'EXCLUDED',
      exclusionCode: 'OUT_OF_SCOPE',
    };
  }
  const f = item.features;
  if (!isFinitePositive(f.timeRemainingMinutes)) {
    return {
      correlationId: item.correlationId,
      outcome: 'EXCLUDED',
      exclusionCode: 'INSUFFICIENT_DATA',
    };
  }

  const featMap = buildLogisticFeatureMap(artifact, item);
  let rawLogit = artifact.intercept;
  const groupContrib: Record<ReasonGroup, number> = {
    TIME_TO_CUTOFF: 0,
    STAGE_AGE: 0,
    STAGE_LOAD: 0,
    WORKLOAD_SIZE: 0,
    WAREHOUSE_CONGESTION: 0,
    PICK_SHORT: 0,
    RESERVATION: 0,
    LABEL_VERIFY: 0,
    DISPATCH_FAIL: 0,
  };

  for (const name of artifact.featureOrder) {
    const w = artifact.weights[name] ?? 0;
    const x = featMap[name] ?? 0;
    const c = w * x;
    rawLogit += c;
    const group = featureToReasonGroup(name);
    if (group) {
      groupContrib[group] += c;
    }
  }

  const calibratedLogit =
    artifact.plattCalibration.coef * rawLogit +
    artifact.plattCalibration.intercept;
  const calibratedProb = Math.min(
    1,
    Math.max(0, stableSigmoid(calibratedLogit)),
  );
  if (!Number.isFinite(calibratedProb)) {
    return {
      correlationId: item.correlationId,
      outcome: 'EXCLUDED',
      exclusionCode: 'INSUFFICIENT_DATA',
    };
  }

  const tier: FulfillmentSlaRiskTier =
    calibratedProb >= artifact.thresholds.highProbability
      ? 'HIGH'
      : calibratedProb >= artifact.thresholds.mediumProbability
        ? 'MEDIUM'
        : 'LOW';

  const activeBins = approvedBinsOverride ?? artifact.calibratedBins;
  const bin = activeBins.find((b, idx) => {
    const isLast = idx === activeBins.length - 1;
    return (
      calibratedProb >= b.minProbability &&
      (isLast
        ? calibratedProb <= b.maxProbability
        : calibratedProb < b.maxProbability)
    );
  });
  const binAbsError = bin
    ? Math.abs(bin.empiricalRate - bin.meanPredicted)
    : Number.POSITIVE_INFINITY;
  const displayProbability =
    bin &&
    bin.calibrated &&
    bin.verifiedOnHoldout === true &&
    bin.distinctParcels >= 30 &&
    binAbsError <= 0.1 + 1e-9
      ? calibratedProb
      : null;

  const refMap =
    artifact.referenceContributions[`${item.warehouseId}|${item.stage}`] ??
    artifact.referenceContributions[`*|${item.stage}`] ??
    {};

  const rankedGroups = (Object.keys(groupContrib) as ReasonGroup[])
    .map((group) => ({
      group,
      excess: groupContrib[group] - (refMap[group] ?? 0),
    }))
    .filter((entry) => entry.excess > 1e-6)
    .sort((a, b) => b.excess - a.excess || a.group.localeCompare(b.group));

  const reasons: FulfillmentSlaRiskReason[] = [];
  const seenReasonCodes = new Set<FulfillmentSlaRiskReason['code']>();
  const pushReason = (reason: FulfillmentSlaRiskReason | null): void => {
    if (
      !reason ||
      seenReasonCodes.has(reason.code) ||
      reasons.length >= MAX_REASONS
    ) {
      return;
    }
    seenReasonCodes.add(reason.code);
    reasons.push(reason);
  };
  // Always surface the action-driving blocker so UI primary signal and grounded explanations
  // stay aligned with recommendationCode even when other continuous features have higher excess.
  pushReason(buildPrimaryBlockerReason(item));
  for (const entry of rankedGroups) {
    pushReason(buildLogisticReason(entry.group, item));
    if (reasons.length >= MAX_REASONS) break;
  }
  if (reasons.length === 0) {
    reasons.push({
      code: 'COHORT_DURATION_PRESSURE',
      evidence: { minutesRemaining: flooredInt(f.timeRemainingMinutes) },
    });
  }

  return {
    correlationId: item.correlationId,
    outcome: 'SCORED',
    source: 'CALIBRATED_LOGISTIC',
    modelVersion: artifact.modelVersion,
    artifactDigest,
    tier,
    rankScore: calibratedProb,
    probability: displayProbability,
    reasons,
    recommendationCode: selectRecommendationCode(item),
    policyVersion: FULFILLMENT_SLA_RISK_POLICY_VERSION,
  };
}

export function scoreWithArtifact(
  artifact: FulfillmentSlaRiskArtifact,
  artifactDigest: string,
  item: FulfillmentSlaRiskBatchItemInput,
  approvedBinsOverride?: readonly CalibratedProbabilityBin[],
): FulfillmentSlaRiskBatchItemOutput {
  if (artifact.source === 'EMPIRICAL_DURATION') {
    return scoreEmpiricalDuration(artifact, artifactDigest, item);
  }
  return scoreCalibratedLogistic(
    artifact,
    artifactDigest,
    item,
    approvedBinsOverride,
  );
}
