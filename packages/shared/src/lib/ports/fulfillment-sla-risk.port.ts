export const FULFILLMENT_SLA_RISK_STAGES = [
  'WAITING_PICK',
  'PICKING',
  'WAITING_PACK',
  'WAITING_LABEL',
  'WAITING_HANDOVER',
] as const;

export type FulfillmentSlaRiskStage =
  (typeof FULFILLMENT_SLA_RISK_STAGES)[number];

export const FULFILLMENT_SLA_RISK_ORDER_KINDS = [
  'SALES',
  'WITHDRAWAL',
] as const;

export type FulfillmentSlaRiskOrderKind =
  (typeof FULFILLMENT_SLA_RISK_ORDER_KINDS)[number];

export const FULFILLMENT_SLA_RISK_SOURCES = [
  'EMPIRICAL_DURATION',
  'CALIBRATED_LOGISTIC',
] as const;

export type FulfillmentSlaRiskSource =
  (typeof FULFILLMENT_SLA_RISK_SOURCES)[number];

export const FULFILLMENT_SLA_RISK_TIERS = ['HIGH', 'MEDIUM', 'LOW'] as const;

export type FulfillmentSlaRiskTier =
  (typeof FULFILLMENT_SLA_RISK_TIERS)[number];

export const FULFILLMENT_SLA_RISK_REASON_CODES = [
  'SHORT_TIME_TO_CUTOFF',
  'STAGE_AGE_ELEVATED',
  'PICK_BACKLOG_HIGH',
  'PICK_REMAINING',
  'WAREHOUSE_CONGESTION',
  'OPEN_PICK_SHORTAGE',
  'RESERVATION_ISSUE',
  'WAITING_FOR_LABEL',
  'DISPATCH_FAILURE',
  'COHORT_DURATION_PRESSURE',
] as const;

export type FulfillmentSlaRiskReasonCode =
  (typeof FULFILLMENT_SLA_RISK_REASON_CODES)[number];

export const FULFILLMENT_SLA_RISK_RECOMMENDATION_CODES = [
  'CHECK_PICK_SHORTAGE',
  'CHECK_RESERVATION',
  'CHECK_LABEL_VERIFICATION',
  'CHECK_DISPATCH_FAILURE',
  'REVIEW_PICK_BACKLOG',
  'REVIEW_PACK_QUEUE',
  'REVIEW_HANDOVER_QUEUE',
] as const;

export type FulfillmentSlaRiskRecommendationCode =
  (typeof FULFILLMENT_SLA_RISK_RECOMMENDATION_CODES)[number];

export const FULFILLMENT_SLA_RISK_POLICY_VERSION = 'v1' as const;
export const FULFILLMENT_SLA_RISK_FEATURE_VERSION = 'v1' as const;

export type FulfillmentSlaRiskReason =
  | {
      readonly code: 'SHORT_TIME_TO_CUTOFF';
      readonly evidence: {
        readonly minutesRemaining: number;
        readonly p50Minutes?: number;
        readonly p80Minutes?: number;
      };
    }
  | {
      readonly code: 'STAGE_AGE_ELEVATED';
      readonly evidence: {
        readonly stageAgeMinutes: number;
        readonly stage: FulfillmentSlaRiskStage;
      };
    }
  | {
      readonly code: 'PICK_BACKLOG_HIGH';
      readonly evidence: {
        readonly stageOtherParcelsCount: number;
        readonly warehouseTotalActiveCount: number;
      };
    }
  | {
      readonly code: 'PICK_REMAINING';
      readonly evidence: {
        readonly remainingPickQty: number;
        readonly distinctSkuCount: number;
      };
    }
  | {
      readonly code: 'WAREHOUSE_CONGESTION';
      readonly evidence: {
        readonly warehouseTotalActiveCount: number;
        readonly handoversLast60mCount: number;
      };
    }
  | {
      readonly code: 'OPEN_PICK_SHORTAGE';
      readonly evidence: {
        readonly remainingPickQty: number;
      };
    }
  | {
      readonly code: 'RESERVATION_ISSUE';
      readonly evidence: {
        readonly remainingPickQty: number;
      };
    }
  | {
      readonly code: 'WAITING_FOR_LABEL';
      readonly evidence: {
        readonly stageAgeMinutes: number;
        readonly isLabelVerifying: boolean;
      };
    }
  | {
      readonly code: 'DISPATCH_FAILURE';
      readonly evidence: {
        readonly stageAgeMinutes: number;
      };
    }
  | {
      readonly code: 'COHORT_DURATION_PRESSURE';
      readonly evidence: {
        readonly minutesRemaining: number;
        readonly p50Minutes?: number;
        readonly p80Minutes?: number;
      };
    };

export interface FulfillmentSlaRiskFeatureVectorV1 {
  readonly stage: FulfillmentSlaRiskStage;
  readonly orderKind: FulfillmentSlaRiskOrderKind;
  readonly timeRemainingMinutes: number | null;
  readonly parcelAgeMinutes: number;
  readonly stageAgeMinutes: number | null;
  readonly distinctSkuCount: number;
  readonly totalItemQty: number;
  readonly totalAllocatedQty: number | null;
  readonly totalPickedQty: number | null;
  readonly remainingPickQty: number | null;
  readonly stageOtherParcelsCount: number;
  readonly warehouseTotalActiveCount: number;
  readonly warehouseBlockedCount: number;
  readonly handoversLast60mCount: number;
  readonly hasOpenPickShort: boolean;
  readonly hasReservationIssue: boolean;
  readonly isLabelVerifying: boolean;
  readonly isDispatchFailed: boolean;
  readonly isSplitParcel: boolean;
}

export interface FulfillmentSlaRiskMissingMaskV1 {
  readonly deadlineAt: boolean;
  readonly stageAgeMinutes: boolean;
  readonly labelMilestoneExact: boolean;
  readonly lotProgress: boolean;
  readonly handoverThroughputWindow: boolean;
}

export interface FulfillmentSlaRiskBatchItemInput {
  readonly correlationId: string;
  readonly warehouseId: string;
  readonly stage: FulfillmentSlaRiskStage;
  readonly orderKind: FulfillmentSlaRiskOrderKind;
  readonly features: FulfillmentSlaRiskFeatureVectorV1;
  readonly missingMask: FulfillmentSlaRiskMissingMaskV1;
}

export interface FulfillmentSlaRiskArtifactRef {
  readonly source: FulfillmentSlaRiskSource;
  readonly artifactPath: string;
  readonly expectedDigest: string;
  readonly featureVersion: typeof FULFILLMENT_SLA_RISK_FEATURE_VERSION;
  readonly warehouseId?: string;
  readonly releaseDecisionPath?: string;
  readonly releaseDecisionDigest?: string;
  readonly requireReleaseDecision?: boolean;
}

export interface FulfillmentSlaRiskBatchRequest {
  readonly featureVersion: typeof FULFILLMENT_SLA_RISK_FEATURE_VERSION;
  readonly artifact: FulfillmentSlaRiskArtifactRef;
  readonly items: readonly FulfillmentSlaRiskBatchItemInput[];
}

export type FulfillmentSlaRiskBatchItemOutput =
  | {
      readonly correlationId: string;
      readonly outcome: 'SCORED';
      readonly source: FulfillmentSlaRiskSource;
      readonly modelVersion: string;
      readonly artifactDigest: string;
      readonly tier: FulfillmentSlaRiskTier;
      readonly rankScore: number;
      readonly probability: number | null;
      readonly reasons: readonly FulfillmentSlaRiskReason[];
      readonly recommendationCode: FulfillmentSlaRiskRecommendationCode;
      readonly policyVersion: typeof FULFILLMENT_SLA_RISK_POLICY_VERSION;
    }
  | {
      readonly correlationId: string;
      readonly outcome: 'EXCLUDED';
      readonly exclusionCode: 'INSUFFICIENT_DATA' | 'OUT_OF_SCOPE';
    };

export type FulfillmentSlaRiskArtifactCheck =
  | {
      readonly valid: true;
      readonly source: FulfillmentSlaRiskSource;
      readonly modelVersion: string;
      readonly digest: string;
      readonly releaseDecisionDigest?: string;
    }
  | {
      readonly valid: false;
      readonly reason: string;
    };

export abstract class FulfillmentSlaRiskModel {
  abstract verifyArtifact(
    ref: FulfillmentSlaRiskArtifactRef,
  ): Promise<FulfillmentSlaRiskArtifactCheck>;

  abstract scoreBatch(
    request: FulfillmentSlaRiskBatchRequest,
  ): Promise<readonly FulfillmentSlaRiskBatchItemOutput[]>;
}
