import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

import {
  FULFILLMENT_SLA_RISK_FEATURE_VERSION,
  FULFILLMENT_SLA_RISK_ORDER_KINDS,
  type FulfillmentSlaRiskOrderKind,
  type FulfillmentSlaRiskSource,
} from '@orca/shared';

export interface EmpiricalCohortStats {
  readonly p50Minutes: number;
  readonly p80Minutes: number;
  readonly distinctParcels: number;
  readonly observationCount: number;
  readonly distinguishesLoad: boolean;
}

export interface EmpiricalDurationArtifact {
  readonly schemaVersion: '1.0';
  readonly source: 'EMPIRICAL_DURATION';
  readonly featureVersion: typeof FULFILLMENT_SLA_RISK_FEATURE_VERSION;
  readonly modelVersion: string;
  readonly trainedAt: string;
  readonly minCohortSamples: number;
  readonly supportedWarehouses: readonly string[];
  readonly supportedOrderKinds: readonly FulfillmentSlaRiskOrderKind[];
  readonly binEdges: {
    readonly stageAgeMinutes: readonly number[];
    readonly stageOtherParcelsCount: readonly number[];
    readonly remainingPickQty: readonly number[];
  };
  readonly cohorts: Readonly<Record<string, EmpiricalCohortStats>>;
}

export interface NumericTransform {
  readonly clipMin: number;
  readonly clipMax: number;
  readonly mean: number;
  readonly std: number;
  readonly imputeValue: number;
}

export interface CalibratedProbabilityBin {
  readonly minProbability: number;
  readonly maxProbability: number;
  readonly distinctParcels: number;
  readonly empiricalRate: number;
  readonly meanPredicted: number;
  readonly calibrated: boolean;
  readonly verifiedOnHoldout?: boolean;
}

interface FulfillmentSlaRiskReleaseDecision {
  readonly schemaVersion: '1.0';
  readonly warehouseId?: string;
  readonly warehouseIds?: readonly string[];
  readonly warehouseTimeZone: string;
  readonly source: FulfillmentSlaRiskSource;
  readonly modelVersion: string;
  readonly artifactDigest: string;
  readonly datasetDigest: string;
  readonly evaluationReportSha256: string;
  readonly evaluatedAt: string;
  readonly gatePassed: boolean;
  readonly approvedProbabilityBins: readonly CalibratedProbabilityBin[];
}

export interface CalibratedLogisticArtifact {
  readonly schemaVersion: '1.0';
  readonly source: 'CALIBRATED_LOGISTIC';
  readonly featureVersion: typeof FULFILLMENT_SLA_RISK_FEATURE_VERSION;
  readonly modelVersion: string;
  readonly trainedAt: string;
  readonly supportedWarehouses: readonly string[];
  readonly supportedOrderKinds: readonly FulfillmentSlaRiskOrderKind[];
  readonly featureOrder: readonly string[];
  readonly numericTransforms: Readonly<Record<string, NumericTransform>>;
  readonly weights: Readonly<Record<string, number>>;
  readonly intercept: number;
  readonly plattCalibration: {
    readonly coef: number;
    readonly intercept: number;
  };
  readonly thresholds: {
    readonly highProbability: number;
    readonly mediumProbability: number;
  };
  readonly calibratedBins: readonly CalibratedProbabilityBin[];
  readonly referenceContributions: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
}

export type FulfillmentSlaRiskArtifact =
  | EmpiricalDurationArtifact
  | CalibratedLogisticArtifact;

const SHA256_HEX = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNumberArray(value: unknown): value is readonly number[] {
  return Array.isArray(value) && value.every((item) => isFiniteNumber(item));
}

function isOrderKinds(
  value: unknown,
): value is readonly FulfillmentSlaRiskOrderKind[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((v) =>
      (FULFILLMENT_SLA_RISK_ORDER_KINDS as readonly string[]).includes(
        String(v),
      ),
    )
  );
}

function isWarehouseScopeItem(value: unknown): value is string {
  return typeof value === 'string' && (value === '*' || UUID.test(value));
}

function isWarehouseScopeList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(isWarehouseScopeItem);
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function digestMatches(actualHex: string, expectedHex: string): boolean {
  const normalizedExpected = expectedHex.trim().toLowerCase();
  if (!SHA256_HEX.test(actualHex) || !SHA256_HEX.test(normalizedExpected)) {
    return false;
  }
  return timingSafeEqual(
    Buffer.from(actualHex, 'hex'),
    Buffer.from(normalizedExpected, 'hex'),
  );
}

export function parseFulfillmentSlaRiskArtifact(
  raw: unknown,
  expectedSource?: FulfillmentSlaRiskSource,
): FulfillmentSlaRiskArtifact | null {
  if (!isRecord(raw)) return null;
  if (raw['schemaVersion'] !== '1.0') return null;
  if (raw['featureVersion'] !== FULFILLMENT_SLA_RISK_FEATURE_VERSION) {
    return null;
  }
  if (
    typeof raw['modelVersion'] !== 'string' ||
    raw['modelVersion'].trim().length === 0 ||
    raw['modelVersion'].length > 128
  ) {
    return null;
  }
  if (
    typeof raw['trainedAt'] !== 'string' ||
    !Number.isFinite(Date.parse(raw['trainedAt']))
  ) {
    return null;
  }
  if (
    !isWarehouseScopeList(raw['supportedWarehouses']) ||
    !isOrderKinds(raw['supportedOrderKinds'])
  ) {
    return null;
  }
  const source = raw['source'];
  if (expectedSource && source !== expectedSource) return null;

  if (source === 'EMPIRICAL_DURATION') {
    const minSamples = raw['minCohortSamples'];
    if (
      typeof minSamples !== 'number' ||
      !Number.isSafeInteger(minSamples) ||
      minSamples < 1
    ) {
      return null;
    }
    const edges = raw['binEdges'];
    if (
      !isRecord(edges) ||
      !isNumberArray(edges['stageAgeMinutes']) ||
      !isNumberArray(edges['stageOtherParcelsCount']) ||
      !isNumberArray(edges['remainingPickQty'])
    ) {
      return null;
    }
    const cohortsRaw = raw['cohorts'];
    if (!isRecord(cohortsRaw)) return null;
    for (const stats of Object.values(cohortsRaw)) {
      if (!isRecord(stats)) return null;
      if (
        !isFiniteNumber(stats['p50Minutes']) ||
        !isFiniteNumber(stats['p80Minutes']) ||
        stats['p50Minutes'] < 0 ||
        stats['p80Minutes'] < stats['p50Minutes'] ||
        typeof stats['distinctParcels'] !== 'number' ||
        !Number.isSafeInteger(stats['distinctParcels']) ||
        stats['distinctParcels'] < 0 ||
        typeof stats['observationCount'] !== 'number' ||
        !Number.isSafeInteger(stats['observationCount']) ||
        stats['observationCount'] < 0 ||
        typeof stats['distinguishesLoad'] !== 'boolean'
      ) {
        return null;
      }
    }
    return raw as unknown as EmpiricalDurationArtifact;
  }

  if (source === 'CALIBRATED_LOGISTIC') {
    const order = raw['featureOrder'];
    if (
      !Array.isArray(order) ||
      order.length === 0 ||
      !order.every((f) => typeof f === 'string' && f.length > 0)
    ) {
      return null;
    }
    const transforms = raw['numericTransforms'];
    const weights = raw['weights'];
    if (!isRecord(transforms) || !isRecord(weights)) return null;
    for (const tr of Object.values(transforms)) {
      if (!isRecord(tr)) return null;
      if (
        !isFiniteNumber(tr['clipMin']) ||
        !isFiniteNumber(tr['clipMax']) ||
        tr['clipMax'] < tr['clipMin'] ||
        !isFiniteNumber(tr['mean']) ||
        !isFiniteNumber(tr['std']) ||
        tr['std'] <= 0 ||
        !isFiniteNumber(tr['imputeValue'])
      ) {
        return null;
      }
    }
    for (const featureName of order) {
      if (!isFiniteNumber(weights[featureName])) return null;
    }
    if (!isFiniteNumber(raw['intercept'])) return null;
    const platt = raw['plattCalibration'];
    if (
      !isRecord(platt) ||
      !isFiniteNumber(platt['coef']) ||
      !isFiniteNumber(platt['intercept'])
    ) {
      return null;
    }
    const thresholds = raw['thresholds'];
    if (
      !isRecord(thresholds) ||
      !isFiniteNumber(thresholds['highProbability']) ||
      !isFiniteNumber(thresholds['mediumProbability']) ||
      thresholds['mediumProbability'] < 0 ||
      thresholds['highProbability'] > 1 ||
      thresholds['highProbability'] < thresholds['mediumProbability']
    ) {
      return null;
    }
    const bins = raw['calibratedBins'];
    if (!Array.isArray(bins)) return null;
    for (const bin of bins) {
      if (!isRecord(bin)) return null;
      if (
        !isFiniteNumber(bin['minProbability']) ||
        !isFiniteNumber(bin['maxProbability']) ||
        bin['minProbability'] < 0 ||
        bin['maxProbability'] > 1 ||
        bin['maxProbability'] < bin['minProbability'] ||
        typeof bin['distinctParcels'] !== 'number' ||
        !Number.isSafeInteger(bin['distinctParcels']) ||
        bin['distinctParcels'] < 0 ||
        !isFiniteNumber(bin['empiricalRate']) ||
        !isFiniteNumber(bin['meanPredicted']) ||
        typeof bin['calibrated'] !== 'boolean' ||
        (bin['verifiedOnHoldout'] !== undefined &&
          typeof bin['verifiedOnHoldout'] !== 'boolean')
      ) {
        return null;
      }
    }
    const refs = raw['referenceContributions'];
    if (!isRecord(refs)) return null;
    for (const refMap of Object.values(refs)) {
      if (!isRecord(refMap)) return null;
      for (const val of Object.values(refMap)) {
        if (!isFiniteNumber(val)) return null;
      }
    }
    return raw as unknown as CalibratedLogisticArtifact;
  }

  return null;
}

function parseReleaseDecision(
  raw: unknown,
): FulfillmentSlaRiskReleaseDecision | null {
  if (!isRecord(raw)) return null;
  if (raw['schemaVersion'] !== '1.0') return null;
  const hasSingleWarehouse = raw['warehouseId'] !== undefined;
  const hasWarehouseList = raw['warehouseIds'] !== undefined;
  if (!hasSingleWarehouse && !hasWarehouseList) {
    return null;
  }
  if (hasSingleWarehouse && !isWarehouseScopeItem(raw['warehouseId'])) {
    return null;
  }
  if (
    hasWarehouseList &&
    (!isWarehouseScopeList(raw['warehouseIds']) ||
      raw['warehouseIds'].length === 0)
  ) {
    return null;
  }
  if (
    typeof raw['warehouseTimeZone'] !== 'string' ||
    raw['warehouseTimeZone'].trim().length === 0
  ) {
    return null;
  }
  const source = raw['source'];
  if (source !== 'EMPIRICAL_DURATION' && source !== 'CALIBRATED_LOGISTIC') {
    return null;
  }
  if (
    typeof raw['modelVersion'] !== 'string' ||
    raw['modelVersion'].trim().length === 0 ||
    raw['modelVersion'].length > 128
  ) {
    return null;
  }
  for (const digestField of [
    'artifactDigest',
    'datasetDigest',
    'evaluationReportSha256',
  ]) {
    const val = raw[digestField];
    if (typeof val !== 'string' || !SHA256_HEX.test(val.toLowerCase())) {
      return null;
    }
  }
  if (
    typeof raw['evaluatedAt'] !== 'string' ||
    !Number.isFinite(Date.parse(raw['evaluatedAt']))
  ) {
    return null;
  }
  if (typeof raw['gatePassed'] !== 'boolean') return null;
  const bins = raw['approvedProbabilityBins'];
  if (!Array.isArray(bins)) return null;
  for (const bin of bins) {
    if (!isRecord(bin)) return null;
    if (
      !isFiniteNumber(bin['minProbability']) ||
      !isFiniteNumber(bin['maxProbability']) ||
      bin['minProbability'] < 0 ||
      bin['maxProbability'] > 1 ||
      bin['maxProbability'] < bin['minProbability'] ||
      typeof bin['distinctParcels'] !== 'number' ||
      !Number.isSafeInteger(bin['distinctParcels']) ||
      bin['distinctParcels'] < 0 ||
      !isFiniteNumber(bin['empiricalRate']) ||
      !isFiniteNumber(bin['meanPredicted']) ||
      typeof bin['calibrated'] !== 'boolean' ||
      typeof bin['verifiedOnHoldout'] !== 'boolean'
    ) {
      return null;
    }
  }
  return raw as unknown as FulfillmentSlaRiskReleaseDecision;
}

export async function loadAndVerifyReleaseDecision(options: {
  readonly decisionPath: string;
  readonly expectedDecisionDigest?: string;
  readonly expectedArtifactDigest: string;
  readonly expectedSource: FulfillmentSlaRiskSource;
  readonly expectedModelVersion: string;
  readonly warehouseId?: string;
}): Promise<
  | {
      readonly ok: true;
      readonly decision: FulfillmentSlaRiskReleaseDecision;
      readonly digest: string;
    }
  | { readonly ok: false; readonly reason: string }
> {
  const trimmedPath = options.decisionPath.trim();
  if (
    !trimmedPath ||
    trimmedPath.startsWith('http://') ||
    trimmedPath.startsWith('https://')
  ) {
    return { ok: false, reason: 'RELEASE_DECISION_PATH_INVALID' };
  }
  const resolved = isAbsolute(trimmedPath)
    ? trimmedPath
    : resolve(process.cwd(), trimmedPath);

  let bytes: Buffer;
  try {
    bytes = await readFile(resolved);
  } catch {
    return { ok: false, reason: 'RELEASE_DECISION_UNREADABLE' };
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ARTIFACT_BYTES) {
    return { ok: false, reason: 'RELEASE_DECISION_SIZE_INVALID' };
  }
  const actualDigest = sha256Hex(bytes);
  if (options.expectedDecisionDigest) {
    if (!digestMatches(actualDigest, options.expectedDecisionDigest)) {
      return { ok: false, reason: 'RELEASE_DECISION_DIGEST_MISMATCH' };
    }
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, reason: 'RELEASE_DECISION_JSON_INVALID' };
  }
  const decision = parseReleaseDecision(parsedJson);
  if (!decision) {
    return { ok: false, reason: 'RELEASE_DECISION_SCHEMA_INVALID' };
  }
  if (!decision.gatePassed) {
    return { ok: false, reason: 'RELEASE_GATE_NOT_PASSED' };
  }
  if (
    decision.source !== options.expectedSource ||
    decision.modelVersion !== options.expectedModelVersion ||
    !digestMatches(decision.artifactDigest, options.expectedArtifactDigest)
  ) {
    return { ok: false, reason: 'RELEASE_DECISION_ARTIFACT_MISMATCH' };
  }
  if (options.warehouseId) {
    const approved = new Set<string>();
    if (decision.warehouseId) {
      approved.add(decision.warehouseId.toLowerCase());
    }
    if (decision.warehouseIds) {
      for (const id of decision.warehouseIds) {
        approved.add(id.toLowerCase());
      }
    }
    if (
      !approved.has('*') &&
      !approved.has(options.warehouseId.toLowerCase())
    ) {
      return { ok: false, reason: 'RELEASE_DECISION_WAREHOUSE_MISMATCH' };
    }
  }
  return { ok: true, decision, digest: actualDigest };
}

export async function loadAndVerifyArtifact(options: {
  readonly artifactPath: string;
  readonly expectedDigest: string;
  readonly expectedSource?: FulfillmentSlaRiskSource;
}): Promise<
  | {
      readonly ok: true;
      readonly artifact: FulfillmentSlaRiskArtifact;
      readonly digest: string;
    }
  | { readonly ok: false; readonly reason: string }
> {
  const trimmedPath = options.artifactPath.trim();
  if (
    !trimmedPath ||
    trimmedPath.startsWith('http://') ||
    trimmedPath.startsWith('https://')
  ) {
    return { ok: false, reason: 'ARTIFACT_PATH_INVALID' };
  }
  const resolved = isAbsolute(trimmedPath)
    ? trimmedPath
    : resolve(process.cwd(), trimmedPath);

  let bytes: Buffer;
  try {
    bytes = await readFile(resolved);
  } catch {
    return { ok: false, reason: 'ARTIFACT_FILE_UNREADABLE' };
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ARTIFACT_BYTES) {
    return { ok: false, reason: 'ARTIFACT_SIZE_INVALID' };
  }
  const digest = sha256Hex(bytes);
  if (!digestMatches(digest, options.expectedDigest)) {
    return { ok: false, reason: 'ARTIFACT_DIGEST_MISMATCH' };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, reason: 'ARTIFACT_JSON_INVALID' };
  }
  const artifact = parseFulfillmentSlaRiskArtifact(
    parsedJson,
    options.expectedSource,
  );
  if (!artifact) {
    return { ok: false, reason: 'ARTIFACT_SCHEMA_INVALID' };
  }
  return { ok: true, artifact, digest };
}
