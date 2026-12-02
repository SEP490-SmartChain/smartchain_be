import { createHash, randomUUID } from 'node:crypto';

import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  ApplicationError,
  buildFulfillmentSlaRiskExplanationPlan,
  FULFILLMENT_SLA_RISK_FEATURE_VERSION,
  FULFILLMENT_SLA_RISK_ORDER_KINDS,
  FULFILLMENT_SLA_RISK_POLICY_VERSION,
  FULFILLMENT_SLA_RISK_REASON_CODES,
  FULFILLMENT_SLA_RISK_RECOMMENDATION_CODES,
  FULFILLMENT_SLA_RISK_SOURCES,
  FULFILLMENT_SLA_RISK_STAGES,
  FULFILLMENT_SLA_RISK_TIERS,
  FulfillmentSlaRiskExplanationModel,
  FulfillmentSlaRiskModel,
  validateFulfillmentSlaRiskExplanationSelection,
  type FulfillmentSlaRiskArtifactRef,
  type FulfillmentSlaRiskBatchItemInput,
  type FulfillmentSlaRiskBatchItemOutput,
  type FulfillmentSlaRiskExplanationFact,
  type FulfillmentSlaRiskExplanationPlan,
  type FulfillmentSlaRiskExplanationSelection,
  type FulfillmentSlaRiskFeatureVectorV1,
  type FulfillmentSlaRiskMissingMaskV1,
  type FulfillmentSlaRiskOrderKind,
  type FulfillmentSlaRiskSource,
  type FulfillmentSlaRiskStage,
  type PickingTargetsSnapshot,
} from '@orca/shared';

import {
  FULFILLMENT_SLA_RISK_STATES,
  type FulfillmentSlaRiskExplanationQueryDto,
  type FulfillmentSlaRiskExplanationRequestDto,
  type FulfillmentSlaRiskExplanationViewDto,
  type FulfillmentSlaRiskItemViewDto,
  type FulfillmentSlaRiskQueryDto,
  type FulfillmentSlaRiskViewDto,
} from '../dto/fulfillment-sla-risk.dto';

const FULFILLMENT_SLA_RISK_JOB = 'fulfillment_sla_risk';
const DEFAULT_TTL_SECONDS = 600;
const DEFAULT_INTERVAL_SECONDS = 300;
const DEFAULT_LEASE_SECONDS = 120;
const DEFAULT_MAX_ACTIVE = 5000;
const DEFAULT_RETENTION_DAYS = 90;
const SCORING_BATCH_LIMIT = 200;
const DISCOVERY_PAGE_LIMIT = 50;
const MAX_DISCOVERED_WAREHOUSES = 500;
const MAX_RECLAIM_PER_TICK = 5;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX = /^[a-f0-9]{64}$/i;

export type FulfillmentSlaRiskMode = 'off' | 'shadow' | 'serve';

interface CaptureClaimResponse {
  readonly claimed: boolean;
  readonly retired?: boolean;
  readonly reason?: string;
  readonly reusedSnapshot?: boolean;
  readonly runId?: string;
  readonly warehouseId?: string;
  readonly bucketUtc?: string;
  readonly asOf?: string;
  readonly scoringEpoch?: number;
  readonly source?: FulfillmentSlaRiskSource | 'SHADOW_CAPTURE' | null;
  readonly modelVersion?: string | null;
  readonly artifactDigest?: string | null;
  readonly approvedForServe?: boolean;
  readonly releaseDecisionDigest?: string | null;
  readonly leaseToken?: string;
  readonly expectedCount?: number;
  readonly activeOver30dCount?: number;
}

interface UnscoredRow {
  readonly fulfillment_order_id: string;
  readonly stage: FulfillmentSlaRiskStage;
  readonly order_kind: FulfillmentSlaRiskOrderKind;
  readonly features: FulfillmentSlaRiskFeatureVectorV1;
  readonly missing_mask: FulfillmentSlaRiskMissingMaskV1;
}

interface VerifiedRef {
  readonly ref: FulfillmentSlaRiskArtifactRef;
  readonly modelVersion: string;
  readonly digest: string;
  readonly releaseDecisionDigest?: string;
}

interface ApprovedReleaseDescriptor {
  readonly source: FulfillmentSlaRiskSource;
  readonly artifactDigest: string;
  readonly releaseDecisionDigest: string;
}

interface CachedExplanationEntry {
  readonly selection: FulfillmentSlaRiskExplanationSelection;
  readonly expiresAtMs: number;
}

type RawFulfillmentSlaRiskItem = FulfillmentSlaRiskItemViewDto & {
  readonly fulfillmentVersion?: number | null;
};

type RawFulfillmentSlaRiskView = Omit<FulfillmentSlaRiskViewDto, 'risks'> & {
  risks: RawFulfillmentSlaRiskItem[];
};

type PickingTargetsReadResult =
  | { readonly status: 'ok'; readonly snapshot: PickingTargetsSnapshot }
  | { readonly status: 'error' };

const MAX_EXPLANATION_CACHE_ENTRIES = 500;
const EXPLANATION_SCOPE_LIMIT = 50;

function isPgSqlState(
  error: unknown,
  sqlState: string,
  textHint?: string,
): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as Record<string, unknown>;
  const meta =
    record['meta'] && typeof record['meta'] === 'object'
      ? (record['meta'] as Record<string, unknown>)
      : undefined;
  if (record['code'] === sqlState || meta?.['code'] === sqlState) {
    return true;
  }
  const message =
    typeof record['message'] === 'string' ? record['message'] : '';
  return (
    message.includes(sqlState) ||
    (textHint !== undefined && message.includes(textHint))
  );
}

function validateBatchOutput(
  outputs: readonly FulfillmentSlaRiskBatchItemOutput[],
  expectedCorrelationIds: readonly string[],
  expectedSource: FulfillmentSlaRiskSource,
  expectedDigest: string,
): boolean {
  if (outputs.length !== expectedCorrelationIds.length) return false;
  const seen = new Set<string>();
  const expectedSet = new Set(expectedCorrelationIds);

  for (const out of outputs) {
    if (!expectedSet.has(out.correlationId) || seen.has(out.correlationId)) {
      return false;
    }
    seen.add(out.correlationId);
    if (out.outcome === 'EXCLUDED') {
      if (
        out.exclusionCode !== 'INSUFFICIENT_DATA' &&
        out.exclusionCode !== 'OUT_OF_SCOPE'
      ) {
        return false;
      }
      continue;
    }
    if (
      out.source !== expectedSource ||
      out.artifactDigest !== expectedDigest ||
      out.policyVersion !== FULFILLMENT_SLA_RISK_POLICY_VERSION ||
      !(FULFILLMENT_SLA_RISK_TIERS as readonly string[]).includes(out.tier) ||
      !Number.isFinite(out.rankScore) ||
      (out.probability !== null &&
        (!Number.isFinite(out.probability) ||
          out.probability < 0 ||
          out.probability > 1)) ||
      !(
        FULFILLMENT_SLA_RISK_RECOMMENDATION_CODES as readonly string[]
      ).includes(out.recommendationCode) ||
      !Array.isArray(out.reasons) ||
      out.reasons.length === 0 ||
      out.reasons.length > 3
    ) {
      return false;
    }
    for (const r of out.reasons) {
      if (
        !(FULFILLMENT_SLA_RISK_REASON_CODES as readonly string[]).includes(
          r.code,
        ) ||
        !r.evidence ||
        typeof r.evidence !== 'object'
      ) {
        return false;
      }
      for (const val of Object.values(r.evidence)) {
        if (typeof val === 'number' && !Number.isFinite(val)) return false;
      }
    }
  }
  return seen.size === expectedCorrelationIds.length;
}

@Injectable()
export class FulfillmentSlaRiskService {
  private readonly logger = new Logger(FulfillmentSlaRiskService.name);
  private roundRobinOffset = 0;
  private lastRetentionPurgeAtMs = 0;
  private readonly explanationCache = new Map<string, CachedExplanationEntry>();
  private readonly inFlightExplanations = new Map<
    string,
    Promise<FulfillmentSlaRiskExplanationSelection | null>
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional() private readonly model?: FulfillmentSlaRiskModel,
    @Optional()
    private readonly explanationModel?: FulfillmentSlaRiskExplanationModel,
  ) {}

  mode(): FulfillmentSlaRiskMode {
    const raw = (
      this.config.get<string>('FULFILLMENT_SLA_RISK_MODE') ?? 'off'
    ).trim();
    if (raw === 'off' || raw === 'shadow' || raw === 'serve') return raw;
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'SLA_RISK.INVALID_MODE',
      message: 'FULFILLMENT_SLA_RISK_MODE must be off, shadow or serve.',
    });
  }

  private allowAllWarehouses(): boolean {
    const raw = this.config.get<string | boolean>(
      'FULFILLMENT_SLA_RISK_ALL_WAREHOUSES',
    );
    return raw === true || (typeof raw === 'string' && raw.trim() === 'true');
  }

  private ttlSeconds(): number {
    return this.boundedInt(
      'FULFILLMENT_SLA_RISK_TTL_SECONDS',
      DEFAULT_TTL_SECONDS,
      60,
      86_400,
    );
  }

  private maxServeAgeSeconds(): number {
    return Math.min(86_400, Math.max(this.ttlSeconds() * 2, 3600));
  }

  private maxActivePerWarehouse(): number {
    return this.boundedInt(
      'FULFILLMENT_SLA_RISK_MAX_ACTIVE_PER_WAREHOUSE',
      DEFAULT_MAX_ACTIVE,
      1,
      50_000,
    );
  }

  private retentionDays(): number {
    return this.boundedInt(
      'FULFILLMENT_SLA_RISK_RETENTION_DAYS',
      DEFAULT_RETENTION_DAYS,
      1,
      3650,
    );
  }

  private bucketSeconds(): number {
    const intervalMs = this.boundedInt(
      'FULFILLMENT_SLA_RISK_INTERVAL_MS',
      DEFAULT_INTERVAL_SECONDS * 1000,
      10_000,
      3_600_000,
    );
    return Math.max(60, Math.floor(intervalMs / 1000));
  }

  pilotWarehouses(): string[] {
    const raw =
      this.config.get<string>('FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES') ?? '';
    if (!raw.trim()) return [];
    const ids = raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const id of ids) {
      if (!UUID_PATTERN.test(id)) {
        throw new ApplicationError({
          category: 'VALIDATION',
          code: 'SLA_RISK.INVALID_PILOT_WAREHOUSE',
          message:
            'FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES must contain valid UUIDs.',
        });
      }
    }
    return ids;
  }

  private isWarehouseInScope(warehouseId: string): boolean {
    const pilot = this.pilotWarehouses();
    if (pilot.length > 0) {
      return pilot.includes(warehouseId);
    }
    return this.allowAllWarehouses();
  }

  private boundedInt(
    key: string,
    fallback: number,
    min: number,
    max: number,
  ): number {
    const raw = this.config.get<string | number>(key);
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'SLA_RISK.INVALID_CONFIGURATION',
        message: `${key} must be an integer between ${min} and ${max}.`,
      });
    }
    return value;
  }

  private artifactRefs(
    warehouseId?: string,
    mode: FulfillmentSlaRiskMode = 'serve',
  ): {
    readonly primary: FulfillmentSlaRiskArtifactRef | null;
    readonly baseline: FulfillmentSlaRiskArtifactRef | null;
  } {
    const requireReleaseDecision = mode === 'serve';
    const build = (
      pathKey: string,
      digestKey: string,
      source: FulfillmentSlaRiskSource,
      decisionPathKey: string,
      decisionDigestKey: string,
    ): FulfillmentSlaRiskArtifactRef | null => {
      const artifactPath = (this.config.get<string>(pathKey) ?? '').trim();
      const expectedDigest = (this.config.get<string>(digestKey) ?? '').trim();
      if (!artifactPath || !expectedDigest) return null;
      if (
        /^https?:\/\//i.test(artifactPath) ||
        !SHA256_HEX.test(expectedDigest)
      ) {
        this.logger.warn({
          event: 'sla_risk_artifact_config_invalid',
          pathKey,
          source,
        });
        return null;
      }
      const releaseDecisionPath = (
        this.config.get<string>(decisionPathKey) ?? ''
      ).trim();
      const releaseDecisionDigest = (
        this.config.get<string>(decisionDigestKey) ?? ''
      ).trim();
      return {
        source,
        artifactPath,
        expectedDigest,
        featureVersion: FULFILLMENT_SLA_RISK_FEATURE_VERSION,
        ...(warehouseId ? { warehouseId } : {}),
        ...(releaseDecisionPath ? { releaseDecisionPath } : {}),
        ...(releaseDecisionDigest ? { releaseDecisionDigest } : {}),
        requireReleaseDecision,
      };
    };

    const primarySourceRaw = (
      this.config.get<string>('FULFILLMENT_SLA_RISK_SOURCE') ??
      'EMPIRICAL_DURATION'
    ).trim();
    const primarySource: FulfillmentSlaRiskSource = (
      FULFILLMENT_SLA_RISK_SOURCES as readonly string[]
    ).includes(primarySourceRaw)
      ? (primarySourceRaw as FulfillmentSlaRiskSource)
      : 'EMPIRICAL_DURATION';

    return {
      primary: build(
        'FULFILLMENT_SLA_RISK_ARTIFACT_PATH',
        'FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST',
        primarySource,
        'FULFILLMENT_SLA_RISK_RELEASE_DECISION_PATH',
        'FULFILLMENT_SLA_RISK_RELEASE_DECISION_DIGEST',
      ),
      baseline: build(
        'FULFILLMENT_SLA_RISK_BASELINE_PATH',
        'FULFILLMENT_SLA_RISK_BASELINE_DIGEST',
        'EMPIRICAL_DURATION',
        'FULFILLMENT_SLA_RISK_BASELINE_RELEASE_DECISION_PATH',
        'FULFILLMENT_SLA_RISK_BASELINE_RELEASE_DECISION_DIGEST',
      ),
    };
  }

  private async resolveApprovedReleases(
    warehouseId: string,
  ): Promise<ApprovedReleaseDescriptor[]> {
    const { primary, baseline } = this.artifactRefs(warehouseId, 'serve');
    const [verifiedPrimary, verifiedBaseline] = await Promise.all([
      this.verifyRef(primary),
      this.verifyRef(baseline),
    ]);
    const approved: ApprovedReleaseDescriptor[] = [];
    for (const item of [verifiedPrimary, verifiedBaseline]) {
      if (item && item.releaseDecisionDigest) {
        approved.push({
          source: item.ref.source,
          artifactDigest: item.digest,
          releaseDecisionDigest: item.releaseDecisionDigest,
        });
      }
    }
    return approved;
  }

  async readRisks(
    context: OrcaDatabaseContext,
    query: FulfillmentSlaRiskQueryDto,
  ): Promise<FulfillmentSlaRiskViewDto> {
    const raw = await this.readRisksRaw(context, query);
    if (!Array.isArray(raw.risks)) {
      return raw;
    }
    return {
      ...raw,
      risks: raw.risks.map((item) => {
        const copy: Record<string, unknown> = { ...item };
        delete copy['fulfillmentVersion'];
        if (!query.includeTargets) {
          delete copy['target'];
          delete copy['targetStateToken'];
        }
        return copy as unknown as FulfillmentSlaRiskItemViewDto;
      }),
    };
  }

  private async readRisksRaw(
    context: OrcaDatabaseContext,
    query: FulfillmentSlaRiskQueryDto,
  ): Promise<RawFulfillmentSlaRiskView> {
    const mode = this.mode();
    const ttlSeconds = this.ttlSeconds();
    // Enforce pilot warehouse scope at serve time even if historical snapshots exist in DB;
    // still invoke orca_sla_risk_read_latest so live Warehouse Manager RLS check runs first (403 on unassigned).
    const effectiveMode: FulfillmentSlaRiskMode =
      mode === 'serve' && !this.isWarehouseInScope(query.warehouseId)
        ? 'off'
        : mode;

    // H1: Verify currently approved primary/fallback artifacts & release decisions for this warehouse
    // BEFORE reading snapshots so unapproved shadow runs and revoked releases are blocked inside TTL.
    const approvedReleases =
      effectiveMode === 'serve'
        ? await this.resolveApprovedReleases(query.warehouseId)
        : [];

    try {
      const rows = await this.prisma.withOrcaActor(
        {
          ...context,
          action: 'execution.read',
          warehouseId: query.warehouseId,
        },
        (tx) =>
          tx.$queryRaw<{ result: RawFulfillmentSlaRiskView }[]>(Prisma.sql`
            SELECT public.orca_sla_risk_read_latest(
              ${query.warehouseId}::uuid,
              ${query.limit}::integer,
              ${ttlSeconds}::integer,
              ${effectiveMode}::text,
              ${JSON.stringify(approvedReleases)}::jsonb,
              ${query.sellerId ?? null}::uuid
            ) AS result
          `),
      );
      const result = rows[0]?.result;
      if (
        !result ||
        !(FULFILLMENT_SLA_RISK_STATES as readonly string[]).includes(
          result.state,
        )
      ) {
        throw new ApplicationError({
          category: 'DEPENDENCY_UNAVAILABLE',
          code: 'SLA_RISK.READ_UNAVAILABLE',
          message: 'Fulfillment SLA risk projection is unavailable.',
          messageKey: 'common.dependencyUnavailable',
          retryable: true,
        });
      }
      return result;
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      if (
        isPgSqlState(
          error,
          '42501',
          'Assigned Warehouse Manager authority is required',
        ) ||
        isPgSqlState(error, '42501', 'Warehouse unavailable')
      ) {
        throw new ApplicationError({
          category: 'AUTHORIZATION',
          code: 'AUTH.FORBIDDEN',
          message: 'Assigned Warehouse Manager authority is required.',
          messageKey: 'common.forbidden',
          cause: error,
        });
      }
      if (isPgSqlState(error, '23514', 'Invalid fulfillment SLA risk query')) {
        throw new ApplicationError({
          category: 'VALIDATION',
          code: 'VALIDATION.INVALID_REQUEST',
          message: 'Invalid fulfillment SLA risk query parameters.',
          messageKey: 'common.badRequest',
          cause: error,
        });
      }
      throw error;
    }
  }

  private async readPickingTargets(
    context: OrcaDatabaseContext,
    warehouseId: string,
    fulfillmentOrderId: string,
  ): Promise<PickingTargetsReadResult> {
    try {
      const rows = await this.prisma.withOrcaActor(
        {
          ...context,
          action: 'execution.read',
          warehouseId,
        },
        (tx) =>
          tx.$queryRaw<{ result: PickingTargetsSnapshot }[]>(Prisma.sql`
            SELECT public.orca_sla_risk_read_picking_targets(
              ${warehouseId}::uuid,
              ${fulfillmentOrderId}::uuid
            ) AS result
          `),
      );
      const res = rows[0]?.result;
      if (
        !res ||
        typeof res !== 'object' ||
        typeof res.eligible !== 'boolean'
      ) {
        this.logger.warn({
          event: 'sla_risk_picking_targets_read_invalid',
          warehouseId,
          fulfillmentOrderId,
        });
        return { status: 'error' };
      }
      return { status: 'ok', snapshot: res };
    } catch (error) {
      if (
        isPgSqlState(
          error,
          '42501',
          'Assigned Warehouse Manager authority is required',
        )
      ) {
        throw new ApplicationError({
          category: 'AUTHORIZATION',
          code: 'AUTH.FORBIDDEN',
          message: 'Assigned Warehouse Manager authority is required.',
          messageKey: 'common.forbidden',
          cause: error,
        });
      }
      this.logger.warn({
        event: 'sla_risk_picking_targets_read_failed',
        warehouseId,
        fulfillmentOrderId,
      });
      return { status: 'error' };
    }
  }

  private resolveActiveParcelForExplanation(
    latest: RawFulfillmentSlaRiskView,
    fulfillmentOrderId: string,
    requestedAsOfMs: number,
    nowMs: number,
  ): {
    readonly parcel: RawFulfillmentSlaRiskItem;
    readonly fulfillmentVersion: number | null;
    readonly asOf: string;
    readonly validUntil: string;
    readonly expiresAtMs: number;
  } {
    const unavailable = () =>
      new ApplicationError({
        category: 'NOT_FOUND',
        code: 'SLA_RISK.PARCEL_UNAVAILABLE',
        message: 'SLA risk explanation is unavailable for this parcel.',
        messageKey: 'common.notFound',
      });

    if (latest.state !== 'READY' || !latest.asOf || !latest.validUntil) {
      throw unavailable();
    }
    const latestAsOfMs = Date.parse(latest.asOf);
    const validUntilMs = Date.parse(latest.validUntil);
    if (
      !Number.isFinite(latestAsOfMs) ||
      !Number.isFinite(validUntilMs) ||
      validUntilMs <= nowMs
    ) {
      throw unavailable();
    }
    const parcel = latest.risks.find(
      (item) => item.fulfillmentOrderId === fulfillmentOrderId,
    );
    if (!parcel) {
      throw unavailable();
    }
    const deadlineMs = Date.parse(parcel.deadlineAt);
    const expiresAtMs = Number.isFinite(deadlineMs)
      ? Math.min(deadlineMs, validUntilMs)
      : Number.NEGATIVE_INFINITY;
    if (expiresAtMs <= nowMs) {
      throw unavailable();
    }
    if (requestedAsOfMs !== latestAsOfMs) {
      throw new ApplicationError({
        category: 'CONFLICT',
        code: 'SLA_RISK.SNAPSHOT_SUPERSEDED',
        message: 'A newer SLA risk snapshot is available for this parcel.',
        messageKey: 'common.conflict',
      });
    }
    const fulfillmentVersion =
      typeof parcel.fulfillmentVersion === 'number' &&
      Number.isInteger(parcel.fulfillmentVersion)
        ? parcel.fulfillmentVersion
        : null;
    return {
      parcel,
      fulfillmentVersion,
      asOf: latest.asOf,
      validUntil: latest.validUntil,
      expiresAtMs,
    };
  }

  private buildExplanationCacheKey(input: {
    readonly warehouseId: string;
    readonly fulfillmentOrderId: string;
    readonly asOf: string;
    readonly stage: FulfillmentSlaRiskStage;
    readonly tier: string;
    readonly fulfillmentVersion: number | null;
    readonly candidatesFingerprint: unknown;
    readonly facts: readonly FulfillmentSlaRiskExplanationFact[];
    readonly modelFingerprint: string;
    readonly locale: string;
  }): string {
    return createHash('sha256')
      .update(
        JSON.stringify({
          w: input.warehouseId,
          f: input.fulfillmentOrderId,
          a: input.asOf,
          s: input.stage,
          t: input.tier,
          v: input.fulfillmentVersion,
          c: input.candidatesFingerprint,
          e: input.facts,
          m: input.modelFingerprint,
          l: input.locale,
        }),
      )
      .digest('hex');
  }

  private pruneExplanationCache(nowMs: number): void {
    for (const [key, entry] of this.explanationCache.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.explanationCache.delete(key);
      }
    }
    while (this.explanationCache.size >= MAX_EXPLANATION_CACHE_ENTRIES) {
      const oldestKey = this.explanationCache.keys().next().value;
      if (!oldestKey) break;
      this.explanationCache.delete(oldestKey);
    }
  }

  /**
   * Grounded per-parcel action-candidate assistant orchestration (UC-166 P1 §3):
   * - Re-uses the exact GET Manager RLS / pilot / provenance / READY / top-50 read path before cache & after I/O.
   * - Reads live verified picking wave/line/shortage targets before cache & after Gemini I/O.
   * - Short-circuits immediately (0 Gemini calls) when the provider is disabled or the parcel has no verified facts/candidates.
   * - Sends ONLY opaque ephemeral candidateId + minimal sanitized facts to Gemini (zero UUIDs/PII/free-text).
   * - Coalesces concurrent requests, caches verified selections bounded to min(deadlineAt, validUntil), and
   *   re-validates live targets after I/O so stale/closed lines never reach the Manager.
   */
  async explainRisk(
    context: OrcaDatabaseContext,
    fulfillmentOrderId: string,
    query: FulfillmentSlaRiskExplanationQueryDto,
    body: FulfillmentSlaRiskExplanationRequestDto,
  ): Promise<FulfillmentSlaRiskExplanationViewDto> {
    const requestedAsOfMs = Date.parse(body.asOf);
    if (!Number.isFinite(requestedAsOfMs)) {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'VALIDATION.INVALID_REQUEST',
        message: 'asOf must be a valid ISO-8601 timestamp with timezone.',
        messageKey: 'common.badRequest',
      });
    }

    const latest = await this.readRisksRaw(context, {
      warehouseId: query.warehouseId,
      limit: EXPLANATION_SCOPE_LIMIT,
      sellerId: query.sellerId,
    });
    const nowMs = Date.now();
    const resolved = this.resolveActiveParcelForExplanation(
      latest,
      fulfillmentOrderId,
      requestedAsOfMs,
      nowMs,
    );

    const parcelUnavailable = () =>
      new ApplicationError({
        category: 'NOT_FOUND',
        code: 'SLA_RISK.PARCEL_UNAVAILABLE',
        message: 'SLA risk explanation is unavailable for this parcel.',
        messageKey: 'common.notFound',
      });
    const targetReadUnavailable = () =>
      new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'SLA_RISK.TARGET_READ_UNAVAILABLE',
        message: 'Live picking targets could not be verified.',
        messageKey: 'common.dependencyUnavailable',
        retryable: true,
      });
    const versionSuperseded = () =>
      new ApplicationError({
        category: 'CONFLICT',
        code: 'SLA_RISK.SNAPSHOT_SUPERSEDED',
        message:
          'Parcel state changed between score read and target verification.',
        messageKey: 'common.conflict',
      });

    let pickingTargets: PickingTargetsSnapshot | null = null;
    if (resolved.parcel.stage === 'PICKING') {
      const targetRead = await this.readPickingTargets(
        context,
        query.warehouseId,
        fulfillmentOrderId,
      );
      if (targetRead.status === 'error') {
        // Medium #1: Fail closed on target read error instead of silently rebuilding stale snapshot reasons.
        throw targetReadUnavailable();
      }
      pickingTargets = targetRead.snapshot;
    }

    // H3: Re-check expiry & live scope eligibility right after live picking projection read.
    if (Date.now() >= resolved.expiresAtMs) {
      throw parcelUnavailable();
    }
    if (pickingTargets && !pickingTargets.eligible) {
      throw parcelUnavailable();
    }
    // Medium #1: Verify parcel version parity between score projection and live picking target read.
    if (
      pickingTargets &&
      resolved.fulfillmentVersion !== null &&
      pickingTargets.fulfillmentVersion !== null &&
      pickingTargets.fulfillmentVersion !== resolved.fulfillmentVersion
    ) {
      throw versionSuperseded();
    }

    const plan = buildFulfillmentSlaRiskExplanationPlan({
      stage: resolved.parcel.stage,
      tier: resolved.parcel.tier,
      recommendationCode: resolved.parcel.recommendationCode,
      reasons: resolved.parcel.reasons,
      fulfillmentOrderId,
      pickingTargets,
    });
    if (!plan) {
      throw parcelUnavailable();
    }

    const buildViewFromPlan = (
      activePlan: FulfillmentSlaRiskExplanationPlan,
      selection: FulfillmentSlaRiskExplanationSelection,
      source: 'TEMPLATE' | 'GEMINI',
      validUntil: string,
    ): FulfillmentSlaRiskExplanationViewDto => {
      const matchedCandidate =
        activePlan.candidates.find(
          (c) => c.candidateId === selection.candidateId,
        ) ?? activePlan.candidates[0];
      if (!matchedCandidate) {
        throw new Error('Missing explanation candidate');
      }
      const facts = selection.factIds
        .map((id) => activePlan.facts.find((fact) => fact.factId === id))
        .filter((fact): fact is FulfillmentSlaRiskExplanationFact =>
          Boolean(fact),
        );
      return {
        fulfillmentOrderId,
        warehouseId: query.warehouseId,
        asOf: resolved.asOf,
        validUntil,
        locale: body.locale,
        source,
        explanationTemplateId: selection.explanationTemplateId,
        recommendationCode: matchedCandidate.recommendationCode,
        candidateAction: matchedCandidate.actionType,
        candidatesCount: activePlan.candidates.length,
        target: matchedCandidate.target ?? null,
        advicePattern:
          source === 'GEMINI' && selection.advicePattern
            ? selection.advicePattern
            : null,
        facts,
      };
    };

    const serializeCandidatesFingerprint = (
      activePlan: FulfillmentSlaRiskExplanationPlan,
    ) =>
      activePlan.candidates.map((c) => ({
        id: c.candidateId,
        a: c.actionType,
        r: c.recommendationCode,
        f: c.factIds,
        m: c.summaryMetrics ?? null,
        t: c.target ?? null,
      }));

    // Short-circuit immediately (0 Gemini calls) when provider is disabled or parcel has no verified facts/candidates.
    if (!this.explanationModel?.isEnabled() || !plan.canUseGemini) {
      return buildViewFromPlan(
        plan,
        plan.defaultSelection,
        'TEMPLATE',
        resolved.validUntil,
      );
    }

    const candidatesFingerprint = serializeCandidatesFingerprint(plan);
    const candidatesFingerprintJson = JSON.stringify(candidatesFingerprint);
    const factsFingerprintJson = JSON.stringify(plan.facts);
    // Medium #1: Zero live countdown values in Gemini prompt/cache/validator so phrasing never freezes.
    const validationOptions = {
      locale: body.locale,
    };

    const cacheKey = this.buildExplanationCacheKey({
      warehouseId: query.warehouseId,
      fulfillmentOrderId,
      asOf: resolved.asOf,
      stage: resolved.parcel.stage,
      tier: resolved.parcel.tier,
      fulfillmentVersion:
        pickingTargets?.fulfillmentVersion ?? resolved.fulfillmentVersion,
      candidatesFingerprint,
      facts: plan.facts,
      modelFingerprint: this.explanationModel.modelFingerprint(),
      locale: body.locale,
    });

    const regenerate = body.regenerate === true;
    const cached = this.explanationCache.get(cacheKey);
    const cacheCheckMs = Date.now();
    let previousAdvicePattern: string | undefined;
    if (
      cached &&
      cached.expiresAtMs > cacheCheckMs &&
      resolved.expiresAtMs > cacheCheckMs
    ) {
      const verifiedCached = validateFulfillmentSlaRiskExplanationSelection(
        cached.selection,
        plan,
        validationOptions,
      );
      if (verifiedCached) {
        if (!regenerate) {
          return buildViewFromPlan(
            plan,
            verifiedCached,
            'GEMINI',
            resolved.validUntil,
          );
        }
        previousAdvicePattern = verifiedCached.advicePattern;
      } else {
        this.explanationCache.delete(cacheKey);
      }
    } else if (cached) {
      this.explanationCache.delete(cacheKey);
    }

    // Coalesce concurrent requests outside any DB transaction.
    const inFlightKey = regenerate ? `${cacheKey}:regen` : cacheKey;
    let pending = this.inFlightExplanations.get(inFlightKey);
    if (!pending) {
      const explanationModel = this.explanationModel;
      pending = (async () => {
        try {
          const providerSelection = await explanationModel.explain({
            stage: plan.stage,
            tier: resolved.parcel.tier,
            locale: body.locale,
            facts: plan.facts,
            candidates: plan.candidates.map((c) => ({
              candidateId: c.candidateId,
              actionType: c.actionType,
              recommendationCode: c.recommendationCode,
              allowedFactIds: c.factIds,
              allowedTemplates: c.allowedTemplates,
              ...(c.summaryMetrics ? { summaryMetrics: c.summaryMetrics } : {}),
            })),
            ...(regenerate ? { regenerate: true } : {}),
            ...(previousAdvicePattern
              ? { avoidAdvicePattern: previousAdvicePattern }
              : {}),
          });
          const verified = validateFulfillmentSlaRiskExplanationSelection(
            providerSelection,
            plan,
            validationOptions,
          );
          if (verified && resolved.expiresAtMs > Date.now()) {
            this.pruneExplanationCache(Date.now());
            this.explanationCache.set(cacheKey, {
              selection: verified,
              expiresAtMs: resolved.expiresAtMs,
            });
          }
          return verified;
        } catch {
          return null;
        } finally {
          this.inFlightExplanations.delete(inFlightKey);
        }
      })();
      this.inFlightExplanations.set(inFlightKey, pending);
    }

    const providerSelection = await pending;

    // Re-verify live Manager authorization, pilot scope, snapshot asOf, parcel eligibility,
    // AND live picking line/shortage target state after network I/O.
    const latestAfter = await this.readRisksRaw(context, {
      warehouseId: query.warehouseId,
      limit: EXPLANATION_SCOPE_LIMIT,
    });
    const verifiedAfter = this.resolveActiveParcelForExplanation(
      latestAfter,
      fulfillmentOrderId,
      requestedAsOfMs,
      Date.now(),
    );
    let pickingTargetsAfter: PickingTargetsSnapshot | null = null;
    if (verifiedAfter.parcel.stage === 'PICKING') {
      const targetReadAfter = await this.readPickingTargets(
        context,
        query.warehouseId,
        fulfillmentOrderId,
      );
      if (targetReadAfter.status === 'error') {
        this.explanationCache.delete(cacheKey);
        throw targetReadUnavailable();
      }
      pickingTargetsAfter = targetReadAfter.snapshot;
    }

    // H3: Re-check deadline/TTL expiry AND live scope eligibility after the final I/O!
    if (
      Date.now() >= verifiedAfter.expiresAtMs ||
      (pickingTargetsAfter && !pickingTargetsAfter.eligible)
    ) {
      this.explanationCache.delete(cacheKey);
      throw parcelUnavailable();
    }
    if (
      pickingTargetsAfter &&
      ((verifiedAfter.fulfillmentVersion !== null &&
        pickingTargetsAfter.fulfillmentVersion !== null &&
        pickingTargetsAfter.fulfillmentVersion !==
          verifiedAfter.fulfillmentVersion) ||
        (pickingTargets &&
          pickingTargets.fulfillmentVersion !== null &&
          pickingTargetsAfter.fulfillmentVersion !== null &&
          pickingTargetsAfter.fulfillmentVersion !==
            pickingTargets.fulfillmentVersion))
    ) {
      this.explanationCache.delete(cacheKey);
      throw versionSuperseded();
    }

    const planAfter = buildFulfillmentSlaRiskExplanationPlan({
      stage: verifiedAfter.parcel.stage,
      tier: verifiedAfter.parcel.tier,
      recommendationCode: verifiedAfter.parcel.recommendationCode,
      reasons: verifiedAfter.parcel.reasons,
      fulfillmentOrderId,
      pickingTargets: pickingTargetsAfter,
    });
    if (!planAfter) {
      this.explanationCache.delete(cacheKey);
      throw parcelUnavailable();
    }

    // M7: Require exact parity of BOTH candidate targets/metrics AND verified facts between
    // what was sent to Gemini and what live DB holds after I/O. If a line UUID, exceptionId,
    // remaining quantity, or evidence fact changed during I/O, fall back cleanly to TEMPLATE.
    if (providerSelection) {
      const candidatesFingerprintAfterJson = JSON.stringify(
        serializeCandidatesFingerprint(planAfter),
      );
      const factsFingerprintAfterJson = JSON.stringify(planAfter.facts);
      if (
        candidatesFingerprintAfterJson === candidatesFingerprintJson &&
        factsFingerprintAfterJson === factsFingerprintJson
      ) {
        const revalidated = validateFulfillmentSlaRiskExplanationSelection(
          providerSelection,
          planAfter,
          validationOptions,
        );
        if (revalidated) {
          return buildViewFromPlan(
            planAfter,
            revalidated,
            'GEMINI',
            verifiedAfter.validUntil,
          );
        }
      }
      // Target, metrics, or evidence facts changed during I/O -> evict stale cache and fall back cleanly.
      this.explanationCache.delete(cacheKey);
    }
    return buildViewFromPlan(
      planAfter,
      planAfter.defaultSelection,
      'TEMPLATE',
      verifiedAfter.validUntil,
    );
  }

  private async verifyRef(
    ref: FulfillmentSlaRiskArtifactRef | null,
  ): Promise<VerifiedRef | null> {
    if (!ref || !this.model) return null;
    const check = await this.model.verifyArtifact(ref);
    if (!check.valid) {
      this.logger.warn({
        event: 'sla_risk_artifact_rejected',
        source: ref.source,
        reason: check.reason,
      });
      return null;
    }
    return {
      ref,
      modelVersion: check.modelVersion,
      digest: check.digest,
      ...(check.releaseDecisionDigest
        ? { releaseDecisionDigest: check.releaseDecisionDigest }
        : {}),
    };
  }

  private bucketStart(now: Date): Date {
    const stepMs = this.bucketSeconds() * 1000;
    return new Date(Math.floor(now.getTime() / stepMs) * stepMs);
  }

  async runTick(now: Date): Promise<void> {
    const mode = this.mode();
    if (mode === 'off') return;

    const pilot = this.pilotWarehouses();
    const allowAll = this.allowAllWarehouses();
    if (pilot.length === 0 && !allowAll) {
      return;
    }

    const warehouses = await this.discoverAllWarehouses(pilot, allowAll);
    if (warehouses.length === 0) return;

    // Rotate starting offset across ticks so competing replicas partition work while every
    // warehouse in scope is refreshed within a single tick (preserving TTL across 3+ warehouses).
    const offset = this.roundRobinOffset % warehouses.length;
    this.roundRobinOffset = (this.roundRobinOffset + 1) % warehouses.length;
    const ordered = [
      ...warehouses.slice(offset),
      ...warehouses.slice(0, offset),
    ];

    const bucketUtc = this.bucketStart(now);
    for (const warehouseId of ordered) {
      try {
        await this.processWarehouseBucket(warehouseId, bucketUtc, mode);
      } catch {
        this.logger.warn({
          event: 'sla_risk_warehouse_tick_failed',
          warehouseId,
        });
      }
    }

    if (now.getTime() - this.lastRetentionPurgeAtMs >= 3_600_000) {
      this.lastRetentionPurgeAtMs = now.getTime();
      await this.purgeExpiredRuns();
    }
  }

  private async discoverAllWarehouses(
    pilot: readonly string[],
    allowAll: boolean,
  ): Promise<string[]> {
    const pilotParam = pilot.length > 0 ? [...pilot] : null;
    const collected: string[] = [];
    let cursor: string | null = null;

    while (collected.length < MAX_DISCOVERED_WAREHOUSES) {
      const remaining = Math.min(
        DISCOVERY_PAGE_LIMIT,
        MAX_DISCOVERED_WAREHOUSES - collected.length,
      );
      const rows = await this.prisma.withSystemJobContext(
        FULFILLMENT_SLA_RISK_JOB,
        'fulfillment_sla_risk.read',
        (tx) =>
          tx.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT id
            FROM public.orca_sla_risk_discover_warehouses(
              ${cursor}::uuid,
              ${remaining}::integer,
              ${pilotParam}::uuid[],
              ${allowAll}::boolean
            )
          `),
        { jobId: 'sla-risk-discovery' },
      );
      if (rows.length === 0) break;
      for (const row of rows) {
        collected.push(row.id);
      }
      if (rows.length < remaining) break;
      const lastId = rows[rows.length - 1]?.id ?? null;
      if (!lastId || lastId === cursor) break;
      cursor = lastId;
    }

    return collected;
  }

  async processWarehouseBucket(
    warehouseId: string,
    bucketUtc: Date,
    mode: FulfillmentSlaRiskMode,
  ): Promise<void> {
    const startedAt = performance.now();
    const { primary, baseline } = this.artifactRefs(warehouseId, mode);
    const verifiedPrimary = await this.verifyRef(primary);
    const verifiedBaseline = await this.verifyRef(baseline);

    // 1. Drain/reclaim any lease-expired CAPTURED runs from earlier buckets before capturing the new bucket.
    await this.drainExpiredCapturedRuns(
      warehouseId,
      mode,
      verifiedPrimary,
      verifiedBaseline,
    );

    const initialVerified = verifiedPrimary ?? verifiedBaseline;
    if (!initialVerified && mode === 'serve') {
      const [cap] = await this.prisma.withSystemJobContext(
        FULFILLMENT_SLA_RISK_JOB,
        'fulfillment_sla_risk.create',
        (tx) =>
          tx.$queryRaw<{ res: CaptureClaimResponse }[]>(Prisma.sql`
            SELECT public.orca_sla_risk_capture_and_claim(
              ${warehouseId}::uuid,
              ${bucketUtc}::timestamptz,
              ${FULFILLMENT_SLA_RISK_FEATURE_VERSION}::text,
              ${DEFAULT_LEASE_SECONDS}::integer,
              ${this.maxActivePerWarehouse()}::integer,
              NULL::text,
              NULL::text,
              NULL::text,
              false::boolean,
              NULL::text
            ) AS res
          `),
        {
          jobId: 'sla-risk-capture',
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        },
      );
      const claim = cap?.res;
      if (claim?.claimed && claim.runId && claim.leaseToken) {
        await this.finalizeRun(
          claim.runId,
          warehouseId,
          claim.leaseToken,
          claim.scoringEpoch ?? 1,
          'MODEL_ARTIFACT_UNAVAILABLE',
        );
      }
      return;
    }

    const captureSource = initialVerified
      ? initialVerified.ref.source
      : 'SHADOW_CAPTURE';
    const captureModelVersion = initialVerified?.modelVersion ?? null;
    const captureDigest = initialVerified?.digest ?? null;
    const approvedForServe =
      mode === 'serve' && Boolean(initialVerified?.releaseDecisionDigest);
    const releaseDecisionDigest = approvedForServe
      ? (initialVerified?.releaseDecisionDigest ?? null)
      : null;

    const [capRow] = await this.prisma.withSystemJobContext(
      FULFILLMENT_SLA_RISK_JOB,
      'fulfillment_sla_risk.create',
      (tx) =>
        tx.$queryRaw<{ res: CaptureClaimResponse }[]>(Prisma.sql`
          SELECT public.orca_sla_risk_capture_and_claim(
            ${warehouseId}::uuid,
            ${bucketUtc}::timestamptz,
            ${FULFILLMENT_SLA_RISK_FEATURE_VERSION}::text,
            ${DEFAULT_LEASE_SECONDS}::integer,
            ${this.maxActivePerWarehouse()}::integer,
            ${captureSource}::text,
            ${captureModelVersion}::text,
            ${captureDigest}::text,
            ${approvedForServe}::boolean,
            ${releaseDecisionDigest}::text
          ) AS res
        `),
      {
        jobId: 'sla-risk-capture',
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      },
    );

    const claim = capRow?.res;
    if (!claim?.claimed || !claim.runId || !claim.leaseToken) {
      this.logger.debug({
        event: 'sla_risk_claim_skipped',
        warehouseId,
        reason: claim?.reason ?? 'NOT_CLAIMED',
      });
      return;
    }

    await this.scoreClaimedRun(
      claim,
      warehouseId,
      mode,
      verifiedPrimary,
      verifiedBaseline,
      startedAt,
    );
  }

  private async drainExpiredCapturedRuns(
    warehouseId: string,
    mode: FulfillmentSlaRiskMode,
    verifiedPrimary: VerifiedRef | null,
    verifiedBaseline: VerifiedRef | null,
  ): Promise<void> {
    const maxServeAgeSeconds = this.maxServeAgeSeconds();
    for (let attempt = 0; attempt < MAX_RECLAIM_PER_TICK; attempt++) {
      const [row] = await this.prisma.withSystemJobContext(
        FULFILLMENT_SLA_RISK_JOB,
        'fulfillment_sla_risk.update',
        (tx) =>
          tx.$queryRaw<{ res: CaptureClaimResponse }[]>(Prisma.sql`
            SELECT public.orca_sla_risk_reclaim_expired_run(
              ${warehouseId}::uuid,
              ${DEFAULT_LEASE_SECONDS}::integer,
              ${maxServeAgeSeconds}::integer
            ) AS res
          `),
        { jobId: 'sla-risk-reclaim' },
      );
      const reclaimed = row?.res;
      if (!reclaimed) break;
      if (reclaimed.retired) {
        this.logger.log({
          event: 'sla_risk_abandoned_run_retired',
          warehouseId,
          runId: reclaimed.runId,
          reason: reclaimed.reason,
        });
        continue;
      }
      if (!reclaimed.claimed || !reclaimed.runId || !reclaimed.leaseToken) {
        break;
      }
      await this.scoreClaimedRun(
        reclaimed,
        warehouseId,
        mode,
        verifiedPrimary,
        verifiedBaseline,
        performance.now(),
      );
    }
  }

  private async scoreClaimedRun(
    claim: CaptureClaimResponse,
    warehouseId: string,
    mode: FulfillmentSlaRiskMode,
    verifiedPrimary: VerifiedRef | null,
    verifiedBaseline: VerifiedRef | null,
    startedAt: number,
  ): Promise<void> {
    const runId = claim.runId;
    if (!runId || !claim.leaseToken) return;
    let leaseToken = claim.leaseToken;
    let scoringEpoch = claim.scoringEpoch ?? 1;

    if (claim.source === 'SHADOW_CAPTURE' || claim.source === null) {
      await this.finalizeRun(
        runId,
        warehouseId,
        leaseToken,
        scoringEpoch,
        null,
      );
      this.logger.log({
        event: 'sla_risk_shadow_captured',
        warehouseId,
        runId,
        expectedCount: claim.expectedCount ?? 0,
        durationMs: Math.round(performance.now() - startedAt),
      });
      return;
    }

    // Resume pinned epoch/digest/provenance from the run; never mix artifacts or upgrade shadow approval in the same epoch.
    const matchesClaimProvenance = (candidate: VerifiedRef | null): boolean => {
      if (!candidate) return false;
      if (
        candidate.ref.source !== claim.source ||
        candidate.digest !== claim.artifactDigest
      ) {
        return false;
      }
      if (claim.approvedForServe) {
        return (
          Boolean(candidate.releaseDecisionDigest) &&
          candidate.releaseDecisionDigest === claim.releaseDecisionDigest
        );
      }
      return true;
    };

    let activeVerified: VerifiedRef | null = null;
    if (matchesClaimProvenance(verifiedPrimary)) {
      activeVerified = verifiedPrimary;
    } else if (matchesClaimProvenance(verifiedBaseline)) {
      activeVerified = verifiedBaseline;
    }

    if (!activeVerified) {
      if (
        verifiedBaseline &&
        (claim.artifactDigest !== verifiedBaseline.digest ||
          claim.approvedForServe !==
            (mode === 'serve' &&
              Boolean(verifiedBaseline.releaseDecisionDigest)))
      ) {
        const reset = await this.resetEpoch(
          runId,
          warehouseId,
          leaseToken,
          verifiedBaseline,
          mode,
        );
        scoringEpoch = reset.scoringEpoch;
        leaseToken = reset.leaseToken;
        activeVerified = verifiedBaseline;
      } else {
        await this.finalizeRun(
          runId,
          warehouseId,
          leaseToken,
          scoringEpoch,
          'MODEL_ARTIFACT_UNAVAILABLE',
        );
        return;
      }
    }

    let fallbackUsed =
      verifiedBaseline !== null &&
      activeVerified.digest === verifiedBaseline.digest;

    while (true) {
      const batch = await this.readUnscoredBatch(
        runId,
        warehouseId,
        leaseToken,
        scoringEpoch,
      );
      if (batch.length === 0) break;

      const correlationMap = new Map<string, string>();
      const batchInputs: FulfillmentSlaRiskBatchItemInput[] = [];
      const correlationIds: string[] = [];

      for (const row of batch) {
        if (
          !(FULFILLMENT_SLA_RISK_STAGES as readonly string[]).includes(
            row.stage,
          ) ||
          !(FULFILLMENT_SLA_RISK_ORDER_KINDS as readonly string[]).includes(
            row.order_kind,
          )
        ) {
          continue;
        }
        const correlationId = randomUUID();
        correlationMap.set(correlationId, row.fulfillment_order_id);
        correlationIds.push(correlationId);
        batchInputs.push({
          correlationId,
          warehouseId,
          stage: row.stage,
          orderKind: row.order_kind,
          features: row.features,
          missingMask: row.missing_mask,
        });
      }

      let scoredOutputs: readonly FulfillmentSlaRiskBatchItemOutput[] | null =
        null;
      if (this.model && batchInputs.length > 0) {
        try {
          const outputs = await this.model.scoreBatch({
            featureVersion: FULFILLMENT_SLA_RISK_FEATURE_VERSION,
            artifact: activeVerified.ref,
            items: batchInputs,
          });
          if (
            validateBatchOutput(
              outputs,
              correlationIds,
              activeVerified.ref.source,
              activeVerified.digest,
            )
          ) {
            scoredOutputs = outputs;
          }
        } catch {
          scoredOutputs = null;
        }
      }

      if (!scoredOutputs) {
        if (!fallbackUsed && verifiedBaseline) {
          fallbackUsed = true;
          const reset = await this.resetEpoch(
            runId,
            warehouseId,
            leaseToken,
            verifiedBaseline,
            mode,
          );
          scoringEpoch = reset.scoringEpoch;
          leaseToken = reset.leaseToken;
          activeVerified = verifiedBaseline;
          continue;
        }
        await this.finalizeRun(
          runId,
          warehouseId,
          leaseToken,
          scoringEpoch,
          'MODEL_SCORING_FAILED',
        );
        return;
      }

      const persistPayload = scoredOutputs.map((out) => ({
        fulfillmentOrderId: correlationMap.get(out.correlationId),
        ...out,
      }));
      await this.writeScores(
        runId,
        warehouseId,
        leaseToken,
        scoringEpoch,
        persistPayload,
      );
    }

    const finalState = await this.finalizeRun(
      runId,
      warehouseId,
      leaseToken,
      scoringEpoch,
      null,
    );
    this.logger.log({
      event: 'sla_risk_run_completed',
      warehouseId,
      runId,
      reusedSnapshot: claim.reusedSnapshot ?? false,
      state: finalState['state'],
      scoringEpoch,
      source: activeVerified.ref.source,
      modelVersion: activeVerified.modelVersion,
      expectedCount: claim.expectedCount ?? 0,
      scoredCount: finalState['scoredCount'] ?? 0,
      durationMs: Math.round(performance.now() - startedAt),
    });
  }

  private async readUnscoredBatch(
    runId: string,
    warehouseId: string,
    leaseToken: string,
    scoringEpoch: number,
  ): Promise<UnscoredRow[]> {
    return this.prisma.withSystemJobContext(
      FULFILLMENT_SLA_RISK_JOB,
      'fulfillment_sla_risk.read',
      (tx) =>
        tx.$queryRaw<UnscoredRow[]>(Prisma.sql`
          SELECT fulfillment_order_id, stage, order_kind, features, missing_mask
          FROM public.orca_sla_risk_read_unscored_batch(
            ${runId}::uuid,
            ${warehouseId}::uuid,
            ${leaseToken}::uuid,
            ${scoringEpoch}::integer,
            ${SCORING_BATCH_LIMIT}::integer
          )
        `),
      { jobId: runId },
    );
  }

  private async writeScores(
    runId: string,
    warehouseId: string,
    leaseToken: string,
    scoringEpoch: number,
    items: unknown[],
  ): Promise<number> {
    const [row] = await this.prisma.withSystemJobContext(
      FULFILLMENT_SLA_RISK_JOB,
      'fulfillment_sla_risk.update',
      (tx) =>
        tx.$queryRaw<{ updated: number }[]>(Prisma.sql`
          SELECT public.orca_sla_risk_write_scores(
            ${runId}::uuid,
            ${warehouseId}::uuid,
            ${leaseToken}::uuid,
            ${scoringEpoch}::integer,
            ${JSON.stringify(items)}::jsonb
          ) AS updated
        `),
      { jobId: runId },
    );
    return row?.updated ?? 0;
  }

  private async resetEpoch(
    runId: string,
    warehouseId: string,
    leaseToken: string,
    target: VerifiedRef,
    mode: FulfillmentSlaRiskMode,
  ): Promise<{ readonly scoringEpoch: number; readonly leaseToken: string }> {
    const approvedForServe =
      mode === 'serve' && Boolean(target.releaseDecisionDigest);
    const releaseDecisionDigest = approvedForServe
      ? (target.releaseDecisionDigest ?? null)
      : null;
    const [row] = await this.prisma.withSystemJobContext(
      FULFILLMENT_SLA_RISK_JOB,
      'fulfillment_sla_risk.update',
      (tx) =>
        tx.$queryRaw<
          {
            res: { scoringEpoch: number; leaseToken: string };
          }[]
        >(Prisma.sql`
          SELECT public.orca_sla_risk_reset_epoch(
            ${runId}::uuid,
            ${warehouseId}::uuid,
            ${leaseToken}::uuid,
            ${target.ref.source}::text,
            ${target.modelVersion}::text,
            ${target.digest}::text,
            ${DEFAULT_LEASE_SECONDS}::integer,
            ${approvedForServe}::boolean,
            ${releaseDecisionDigest}::text
          ) AS res
        `),
      { jobId: runId },
    );
    if (!row?.res) {
      throw new Error('Failed to reset SLA risk scoring epoch');
    }
    return row.res;
  }

  private async finalizeRun(
    runId: string,
    warehouseId: string,
    leaseToken: string,
    scoringEpoch: number,
    failErrorCode: string | null,
  ): Promise<Record<string, unknown>> {
    const [row] = await this.prisma.withSystemJobContext(
      FULFILLMENT_SLA_RISK_JOB,
      'fulfillment_sla_risk.update',
      (tx) =>
        tx.$queryRaw<{ res: Record<string, unknown> }[]>(Prisma.sql`
          SELECT public.orca_sla_risk_finalize_run(
            ${runId}::uuid,
            ${warehouseId}::uuid,
            ${leaseToken}::uuid,
            ${scoringEpoch}::integer,
            ${failErrorCode}::text
          ) AS res
        `),
      { jobId: runId },
    );
    return row?.res ?? {};
  }

  private async purgeExpiredRuns(): Promise<void> {
    try {
      await this.prisma.withSystemJobContext(
        FULFILLMENT_SLA_RISK_JOB,
        'fulfillment_sla_risk.update',
        (tx) =>
          tx.$queryRaw(Prisma.sql`
            SELECT public.orca_sla_risk_purge_expired(
              ${this.retentionDays()}::integer,
              50::integer
            )
          `),
        { jobId: 'sla-risk-retention' },
      );
    } catch {
      this.logger.warn({ event: 'sla_risk_retention_purge_skipped' });
    }
  }
}
