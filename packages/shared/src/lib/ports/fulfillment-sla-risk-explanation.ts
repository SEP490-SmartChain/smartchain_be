import type {
  FulfillmentSlaRiskReason,
  FulfillmentSlaRiskRecommendationCode,
  FulfillmentSlaRiskStage,
  FulfillmentSlaRiskTier,
} from './fulfillment-sla-risk.port';

export const FULFILLMENT_SLA_RISK_EXPLANATION_LOCALES = ['vi', 'en'] as const;
export type FulfillmentSlaRiskExplanationLocale =
  (typeof FULFILLMENT_SLA_RISK_EXPLANATION_LOCALES)[number];

export const FULFILLMENT_SLA_RISK_EXPLANATION_SOURCES = [
  'TEMPLATE',
  'GEMINI',
] as const;
export type FulfillmentSlaRiskExplanationSource =
  (typeof FULFILLMENT_SLA_RISK_EXPLANATION_SOURCES)[number];

export const FULFILLMENT_SLA_RISK_FACT_KINDS = [
  'BLOCKER_EVENT',
  'SCORE_DRIVER',
  'MISSING_REFERENCE',
] as const;
export type FulfillmentSlaRiskFactKind =
  (typeof FULFILLMENT_SLA_RISK_FACT_KINDS)[number];

export const FULFILLMENT_SLA_RISK_FACT_IDS = [
  'OPEN_PICK_SHORTAGE',
  'RESERVATION_ISSUE',
  'DISPATCH_FAILURE',
  'WAITING_FOR_LABEL',
  'TIME_REMAINING',
  'COHORT_BENCHMARK',
  'BENCHMARK_MISSING',
  'STAGE_AGE_ELEVATED',
  'PICK_REMAINING',
  'STAGE_QUEUE_LOAD',
  'WAREHOUSE_THROUGHPUT_LOAD',
] as const;
export type FulfillmentSlaRiskFactId =
  (typeof FULFILLMENT_SLA_RISK_FACT_IDS)[number];

export const FULFILLMENT_SLA_RISK_CANDIDATE_ACTIONS = [
  'VIEW_OPEN_SHORTAGE',
  'CHECK_PICK_PROGRESS',
  'CHECK_RESERVATION',
  'CHECK_DISPATCH_FAILURE',
  'CHECK_LABEL_VERIFICATION',
  'REVIEW_PICK_BACKLOG',
  'REVIEW_PACK_QUEUE',
  'REVIEW_HANDOVER_QUEUE',
] as const;
export type FulfillmentSlaRiskCandidateAction =
  (typeof FULFILLMENT_SLA_RISK_CANDIDATE_ACTIONS)[number];

export const FULFILLMENT_SLA_RISK_EXPLANATION_TEMPLATE_IDS = [
  'SHORTAGE_WITH_TIME_PRESSURE',
  'SHORTAGE_WITH_WORKLOAD',
  'SHORTAGE_PRIMARY',
  'RESERVATION_WITH_TIME_PRESSURE',
  'RESERVATION_WITH_QUEUE_PRESSURE',
  'RESERVATION_PRIMARY',
  'DISPATCH_FAILURE_WITH_TIME_PRESSURE',
  'DISPATCH_FAILURE_PRIMARY',
  'LABEL_VERIFYING_WITH_TIME_PRESSURE',
  'LABEL_VERIFYING_PRIMARY',
  'PICK_TIME_VS_BENCHMARK',
  'PICK_REMAINING_WORKLOAD',
  'PICK_QUEUE_AND_AGE',
  'PICK_TIME_ONLY',
  'PICK_NO_BENCHMARK',
  'PACK_TIME_VS_BENCHMARK',
  'PACK_WAITING_LABEL_DELAY',
  'PACK_QUEUE_AND_AGE',
  'PACK_TIME_ONLY',
  'PACK_NO_BENCHMARK',
  'HANDOVER_TIME_VS_BENCHMARK',
  'HANDOVER_QUEUE_AND_CONGESTION',
  'HANDOVER_TIME_ONLY',
  'HANDOVER_NO_BENCHMARK',
] as const;
export type FulfillmentSlaRiskExplanationTemplateId =
  (typeof FULFILLMENT_SLA_RISK_EXPLANATION_TEMPLATE_IDS)[number];

export type FulfillmentSlaRiskExplanationFact =
  | {
      readonly factId: 'OPEN_PICK_SHORTAGE';
      readonly kind: 'BLOCKER_EVENT';
      readonly reasonCode: 'OPEN_PICK_SHORTAGE';
      readonly metrics: { readonly remainingPickQty: number };
    }
  | {
      readonly factId: 'RESERVATION_ISSUE';
      readonly kind: 'BLOCKER_EVENT';
      readonly reasonCode: 'RESERVATION_ISSUE';
      readonly metrics: { readonly remainingPickQty: number };
    }
  | {
      readonly factId: 'DISPATCH_FAILURE';
      readonly kind: 'BLOCKER_EVENT';
      readonly reasonCode: 'DISPATCH_FAILURE';
      readonly metrics: { readonly stageAgeMinutes: number };
    }
  | {
      readonly factId: 'WAITING_FOR_LABEL';
      readonly kind: 'BLOCKER_EVENT';
      readonly reasonCode: 'WAITING_FOR_LABEL';
      readonly metrics: {
        readonly stageAgeMinutes: number;
        readonly isLabelVerifying: boolean;
      };
    }
  | {
      readonly factId: 'TIME_REMAINING';
      readonly kind: 'SCORE_DRIVER';
      readonly reasonCode: 'SHORT_TIME_TO_CUTOFF' | 'COHORT_DURATION_PRESSURE';
      readonly metrics: { readonly minutesRemaining: number };
    }
  | {
      readonly factId: 'COHORT_BENCHMARK';
      readonly kind: 'SCORE_DRIVER';
      readonly reasonCode: 'SHORT_TIME_TO_CUTOFF' | 'COHORT_DURATION_PRESSURE';
      readonly metrics: {
        readonly p50Minutes?: number;
        readonly p80Minutes?: number;
      };
    }
  | {
      readonly factId: 'BENCHMARK_MISSING';
      readonly kind: 'MISSING_REFERENCE';
      readonly reasonCode: 'COHORT_DURATION_PRESSURE';
      readonly metrics: { readonly minutesRemaining: number };
    }
  | {
      readonly factId: 'STAGE_AGE_ELEVATED';
      readonly kind: 'SCORE_DRIVER';
      readonly reasonCode: 'STAGE_AGE_ELEVATED';
      readonly metrics: {
        readonly stageAgeMinutes: number;
        readonly stage: FulfillmentSlaRiskStage;
      };
    }
  | {
      readonly factId: 'PICK_REMAINING';
      readonly kind: 'SCORE_DRIVER';
      readonly reasonCode: 'PICK_REMAINING';
      readonly metrics: {
        readonly remainingPickQty: number;
        readonly distinctSkuCount: number;
      };
    }
  | {
      readonly factId: 'STAGE_QUEUE_LOAD';
      readonly kind: 'SCORE_DRIVER';
      readonly reasonCode: 'PICK_BACKLOG_HIGH';
      readonly metrics: {
        readonly stageOtherParcelsCount: number;
        readonly warehouseTotalActiveCount: number;
      };
    }
  | {
      readonly factId: 'WAREHOUSE_THROUGHPUT_LOAD';
      readonly kind: 'SCORE_DRIVER';
      readonly reasonCode: 'WAREHOUSE_CONGESTION';
      readonly metrics: {
        readonly warehouseTotalActiveCount: number;
        readonly handoversLast60mCount: number;
      };
    };

export type FulfillmentSlaRiskVerifiedTarget =
  | {
      readonly kind: 'picking_shortage_line';
      readonly waveId: string;
      readonly waveCode: string;
      readonly lineId: string;
      readonly exceptionId: string;
    }
  | {
      readonly kind: 'picking_progress_line';
      readonly waveId: string;
      readonly waveCode: string;
      readonly lineId: string;
    }
  | {
      readonly kind: 'picking_wave';
      readonly waveId: string;
      readonly waveCode: string;
    }
  | { readonly kind: 'picking_waves_list' }
  | { readonly kind: 'picking_backlog' }
  | {
      readonly kind: 'packing_parcel';
      readonly fulfillmentOrderId: string;
    }
  | {
      readonly kind: 'handover_parcel';
      readonly fulfillmentOrderId: string;
    }
  | { readonly kind: 'shipments_list' };

export interface PickingTargetLineInfo {
  readonly lineId: string;
  readonly waveId: string;
  readonly waveCode: string;
  readonly waveStatus: string;
  readonly exceptionId?: string;
  readonly binCode: string;
  readonly sku: string;
  readonly allocatedQty: number;
  readonly pickedQty: number;
  readonly remainingQty: number;
}

export interface PickingTargetsSnapshot {
  readonly eligible: boolean;
  readonly fulfillmentStatus: string | null;
  readonly fulfillmentVersion: number | null;
  readonly activeWaveId: string | null;
  readonly activeWaveCode: string | null;
  readonly activeWaveStatus: string | null;
  readonly shortageLines: readonly PickingTargetLineInfo[];
  readonly unblockedPickLines: readonly PickingTargetLineInfo[];
  readonly allRemainingBlockedByShortage: boolean;
}

export type QuantitativeGate =
  | 'NONE'
  | 'TIME_PRESSURE'
  | 'BENCHMARK_PRESSURE'
  | 'WORKLOAD_OR_QUEUE_PRESSURE'
  | 'QUEUE_OR_AGE_PRESSURE'
  | 'PICK_WORKLOAD'
  | 'MISSING_BENCHMARK';

export interface ExplanationTemplateSpec {
  readonly templateId: FulfillmentSlaRiskExplanationTemplateId;
  readonly recommendationCode: FulfillmentSlaRiskRecommendationCode;
  readonly requiredFactIds: readonly FulfillmentSlaRiskFactId[];
  readonly anyOfFactIds?: readonly FulfillmentSlaRiskFactId[];
  readonly gate: QuantitativeGate;
  readonly description: string;
}

const FULFILLMENT_SLA_RISK_EXPLANATION_TEMPLATES: readonly ExplanationTemplateSpec[] =
  [
    {
      templateId: 'SHORTAGE_WITH_TIME_PRESSURE',
      recommendationCode: 'CHECK_PICK_SHORTAGE',
      requiredFactIds: ['OPEN_PICK_SHORTAGE', 'TIME_REMAINING'],
      gate: 'TIME_PRESSURE',
      description:
        'Connect confirmed open picking shortage with quantitatively tight remaining time before cutoff.',
    },
    {
      templateId: 'SHORTAGE_WITH_WORKLOAD',
      recommendationCode: 'CHECK_PICK_SHORTAGE',
      requiredFactIds: ['OPEN_PICK_SHORTAGE'],
      anyOfFactIds: [
        'PICK_REMAINING',
        'STAGE_AGE_ELEVATED',
        'STAGE_QUEUE_LOAD',
        'WAREHOUSE_THROUGHPUT_LOAD',
      ],
      gate: 'WORKLOAD_OR_QUEUE_PRESSURE',
      description:
        'Connect confirmed open picking shortage with remaining unpicked units or elevated stage load.',
    },
    {
      templateId: 'SHORTAGE_PRIMARY',
      recommendationCode: 'CHECK_PICK_SHORTAGE',
      requiredFactIds: ['OPEN_PICK_SHORTAGE'],
      gate: 'NONE',
      description:
        'Focus on inspecting the confirmed open picking shortage first.',
    },
    {
      templateId: 'RESERVATION_WITH_TIME_PRESSURE',
      recommendationCode: 'CHECK_RESERVATION',
      requiredFactIds: ['RESERVATION_ISSUE', 'TIME_REMAINING'],
      gate: 'TIME_PRESSURE',
      description:
        'Connect unreserved stock issue with quantitatively tight remaining time before cutoff.',
    },
    {
      templateId: 'RESERVATION_WITH_QUEUE_PRESSURE',
      recommendationCode: 'CHECK_RESERVATION',
      requiredFactIds: ['RESERVATION_ISSUE'],
      anyOfFactIds: [
        'STAGE_QUEUE_LOAD',
        'WAREHOUSE_THROUGHPUT_LOAD',
        'STAGE_AGE_ELEVATED',
        'PICK_REMAINING',
      ],
      gate: 'WORKLOAD_OR_QUEUE_PRESSURE',
      description:
        'Connect unreserved stock issue with elevated queue load or stage dwell time.',
    },
    {
      templateId: 'RESERVATION_PRIMARY',
      recommendationCode: 'CHECK_RESERVATION',
      requiredFactIds: ['RESERVATION_ISSUE'],
      gate: 'NONE',
      description:
        'Focus on checking stock reservation status before wave release.',
    },
    {
      templateId: 'DISPATCH_FAILURE_WITH_TIME_PRESSURE',
      recommendationCode: 'CHECK_DISPATCH_FAILURE',
      requiredFactIds: ['DISPATCH_FAILURE', 'TIME_REMAINING'],
      gate: 'TIME_PRESSURE',
      description:
        'Connect failed carrier dispatch booking with quantitatively tight cutoff window.',
    },
    {
      templateId: 'DISPATCH_FAILURE_PRIMARY',
      recommendationCode: 'CHECK_DISPATCH_FAILURE',
      requiredFactIds: ['DISPATCH_FAILURE'],
      gate: 'NONE',
      description: 'Focus on inspecting the carrier dispatch failure first.',
    },
    {
      templateId: 'LABEL_VERIFYING_WITH_TIME_PRESSURE',
      recommendationCode: 'CHECK_LABEL_VERIFICATION',
      requiredFactIds: ['WAITING_FOR_LABEL', 'TIME_REMAINING'],
      gate: 'TIME_PRESSURE',
      description:
        'Connect pending label verification with quantitatively tight remaining time.',
    },
    {
      templateId: 'LABEL_VERIFYING_PRIMARY',
      recommendationCode: 'CHECK_LABEL_VERIFICATION',
      requiredFactIds: ['WAITING_FOR_LABEL'],
      gate: 'NONE',
      description: 'Focus on checking pending shipping label verification.',
    },
    {
      templateId: 'PICK_TIME_VS_BENCHMARK',
      recommendationCode: 'REVIEW_PICK_BACKLOG',
      requiredFactIds: ['TIME_REMAINING', 'COHORT_BENCHMARK'],
      gate: 'BENCHMARK_PRESSURE',
      description:
        'Compare remaining time before cutoff against historical cohort duration.',
    },
    {
      templateId: 'PICK_REMAINING_WORKLOAD',
      recommendationCode: 'REVIEW_PICK_BACKLOG',
      requiredFactIds: ['PICK_REMAINING'],
      gate: 'PICK_WORKLOAD',
      description:
        'Highlight remaining unpicked units when prioritizing active picking progress.',
    },
    {
      templateId: 'PICK_QUEUE_AND_AGE',
      recommendationCode: 'REVIEW_PICK_BACKLOG',
      requiredFactIds: [],
      anyOfFactIds: [
        'STAGE_AGE_ELEVATED',
        'STAGE_QUEUE_LOAD',
        'WAREHOUSE_THROUGHPUT_LOAD',
      ],
      gate: 'QUEUE_OR_AGE_PRESSURE',
      description:
        'Highlight elevated stage dwell time or active queue volume in picking.',
    },
    {
      templateId: 'PICK_NO_BENCHMARK',
      recommendationCode: 'REVIEW_PICK_BACKLOG',
      requiredFactIds: ['TIME_REMAINING', 'BENCHMARK_MISSING'],
      gate: 'MISSING_BENCHMARK',
      description:
        'State known remaining time before cutoff when historical cohort quantiles are unavailable.',
    },
    {
      templateId: 'PICK_TIME_ONLY',
      recommendationCode: 'REVIEW_PICK_BACKLOG',
      requiredFactIds: [],
      anyOfFactIds: ['TIME_REMAINING', 'BENCHMARK_MISSING'],
      gate: 'NONE',
      description:
        'Remind manager to check picking progress based on remaining time to cutoff.',
    },
    {
      templateId: 'PACK_TIME_VS_BENCHMARK',
      recommendationCode: 'REVIEW_PACK_QUEUE',
      requiredFactIds: ['TIME_REMAINING', 'COHORT_BENCHMARK'],
      gate: 'BENCHMARK_PRESSURE',
      description:
        'Compare remaining time before cutoff against historical packing-to-handover duration.',
    },
    {
      templateId: 'PACK_WAITING_LABEL_DELAY',
      recommendationCode: 'REVIEW_PACK_QUEUE',
      requiredFactIds: ['WAITING_FOR_LABEL'],
      gate: 'NONE',
      description:
        'Highlight delay while waiting for the shipping label after packing.',
    },
    {
      templateId: 'PACK_QUEUE_AND_AGE',
      recommendationCode: 'REVIEW_PACK_QUEUE',
      requiredFactIds: [],
      anyOfFactIds: [
        'STAGE_AGE_ELEVATED',
        'STAGE_QUEUE_LOAD',
        'WAREHOUSE_THROUGHPUT_LOAD',
      ],
      gate: 'QUEUE_OR_AGE_PRESSURE',
      description:
        'Highlight elevated stage dwell time or active queue volume in packing.',
    },
    {
      templateId: 'PACK_NO_BENCHMARK',
      recommendationCode: 'REVIEW_PACK_QUEUE',
      requiredFactIds: ['TIME_REMAINING', 'BENCHMARK_MISSING'],
      gate: 'MISSING_BENCHMARK',
      description:
        'State known remaining time before cutoff when packing cohort quantiles are unavailable.',
    },
    {
      templateId: 'PACK_TIME_ONLY',
      recommendationCode: 'REVIEW_PACK_QUEUE',
      requiredFactIds: [],
      anyOfFactIds: ['TIME_REMAINING', 'BENCHMARK_MISSING'],
      gate: 'NONE',
      description:
        'Remind manager to check packing progress based on remaining time to cutoff.',
    },
    {
      templateId: 'HANDOVER_TIME_VS_BENCHMARK',
      recommendationCode: 'REVIEW_HANDOVER_QUEUE',
      requiredFactIds: ['TIME_REMAINING', 'COHORT_BENCHMARK'],
      gate: 'BENCHMARK_PRESSURE',
      description:
        'Compare remaining time before cutoff against historical handover duration.',
    },
    {
      templateId: 'HANDOVER_QUEUE_AND_CONGESTION',
      recommendationCode: 'REVIEW_HANDOVER_QUEUE',
      requiredFactIds: [],
      anyOfFactIds: [
        'STAGE_AGE_ELEVATED',
        'STAGE_QUEUE_LOAD',
        'WAREHOUSE_THROUGHPUT_LOAD',
      ],
      gate: 'QUEUE_OR_AGE_PRESSURE',
      description:
        'Highlight waiting time or active outbound volume before carrier handover.',
    },
    {
      templateId: 'HANDOVER_NO_BENCHMARK',
      recommendationCode: 'REVIEW_HANDOVER_QUEUE',
      requiredFactIds: ['TIME_REMAINING', 'BENCHMARK_MISSING'],
      gate: 'MISSING_BENCHMARK',
      description:
        'State known remaining time before cutoff when handover cohort quantiles are unavailable.',
    },
    {
      templateId: 'HANDOVER_TIME_ONLY',
      recommendationCode: 'REVIEW_HANDOVER_QUEUE',
      requiredFactIds: [],
      anyOfFactIds: ['TIME_REMAINING', 'BENCHMARK_MISSING'],
      gate: 'NONE',
      description:
        'Remind manager to prioritize carrier handover based on remaining time.',
    },
  ];

export interface FulfillmentSlaRiskActionCandidate {
  readonly candidateId: string;
  readonly actionType: FulfillmentSlaRiskCandidateAction;
  readonly recommendationCode: FulfillmentSlaRiskRecommendationCode;
  readonly factIds: readonly FulfillmentSlaRiskFactId[];
  readonly allowedTemplates: readonly ExplanationTemplateSpec[];
  readonly defaultFactIds: readonly FulfillmentSlaRiskFactId[];
  readonly defaultTemplateId: FulfillmentSlaRiskExplanationTemplateId;
  readonly summaryMetrics?: Readonly<Record<string, number>>;
  readonly target?: FulfillmentSlaRiskVerifiedTarget;
}

export interface FulfillmentSlaRiskExplanationSelection {
  readonly candidateId: string;
  readonly factIds: readonly FulfillmentSlaRiskFactId[];
  readonly explanationTemplateId: FulfillmentSlaRiskExplanationTemplateId;
  readonly recommendationCode: FulfillmentSlaRiskRecommendationCode;
  readonly advicePattern?: string;
}

export interface FulfillmentSlaRiskExplanationPlan {
  readonly stage: FulfillmentSlaRiskStage;
  readonly facts: readonly FulfillmentSlaRiskExplanationFact[];
  readonly candidates: readonly FulfillmentSlaRiskActionCandidate[];
  readonly defaultSelection: FulfillmentSlaRiskExplanationSelection;
  readonly canUseGemini: boolean;
}

export interface FulfillmentSlaRiskProviderCandidate {
  readonly candidateId: string;
  readonly actionType: FulfillmentSlaRiskCandidateAction;
  readonly recommendationCode: FulfillmentSlaRiskRecommendationCode;
  readonly allowedFactIds: readonly FulfillmentSlaRiskFactId[];
  readonly allowedTemplates: readonly ExplanationTemplateSpec[];
  readonly summaryMetrics?: Readonly<Record<string, number>>;
}

export interface FulfillmentSlaRiskExplanationProviderRequest {
  readonly stage: FulfillmentSlaRiskStage;
  readonly tier?: FulfillmentSlaRiskTier;
  readonly locale: FulfillmentSlaRiskExplanationLocale;
  readonly facts: readonly FulfillmentSlaRiskExplanationFact[];
  readonly candidates: readonly FulfillmentSlaRiskProviderCandidate[];
  readonly regenerate?: boolean;
  readonly avoidAdvicePattern?: string;
}

export abstract class FulfillmentSlaRiskExplanationModel {
  abstract isEnabled(): boolean;
  abstract modelFingerprint(): string;
  abstract explain(
    request: FulfillmentSlaRiskExplanationProviderRequest,
  ): Promise<FulfillmentSlaRiskExplanationSelection | null>;
}

const ELEVATED_STAGE_AGE_MIN = 45;
const HIGH_STAGE_QUEUE_MIN = 5;
const HIGH_WAREHOUSE_ACTIVE_MIN = 15;
const FALLBACK_TIGHT_TIME_MIN = 60;

function isPositiveFinite(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function roundNonNegative(value: number): number {
  return Math.max(0, Math.round(value));
}

function extractFulfillmentSlaRiskFacts(
  reasons: readonly FulfillmentSlaRiskReason[],
): FulfillmentSlaRiskExplanationFact[] {
  const facts: FulfillmentSlaRiskExplanationFact[] = [];
  const seen = new Set<FulfillmentSlaRiskFactId>();
  const pushUnique = (fact: FulfillmentSlaRiskExplanationFact): void => {
    if (seen.has(fact.factId)) return;
    seen.add(fact.factId);
    facts.push(fact);
  };

  for (const reason of reasons) {
    switch (reason.code) {
      case 'OPEN_PICK_SHORTAGE':
        pushUnique({
          factId: 'OPEN_PICK_SHORTAGE',
          kind: 'BLOCKER_EVENT',
          reasonCode: 'OPEN_PICK_SHORTAGE',
          metrics: {
            remainingPickQty: roundNonNegative(
              reason.evidence.remainingPickQty,
            ),
          },
        });
        break;
      case 'RESERVATION_ISSUE':
        pushUnique({
          factId: 'RESERVATION_ISSUE',
          kind: 'BLOCKER_EVENT',
          reasonCode: 'RESERVATION_ISSUE',
          metrics: {
            remainingPickQty: roundNonNegative(
              reason.evidence.remainingPickQty,
            ),
          },
        });
        break;
      case 'DISPATCH_FAILURE':
        pushUnique({
          factId: 'DISPATCH_FAILURE',
          kind: 'BLOCKER_EVENT',
          reasonCode: 'DISPATCH_FAILURE',
          metrics: {
            stageAgeMinutes: roundNonNegative(reason.evidence.stageAgeMinutes),
          },
        });
        break;
      case 'WAITING_FOR_LABEL':
        pushUnique({
          factId: 'WAITING_FOR_LABEL',
          kind: 'BLOCKER_EVENT',
          reasonCode: 'WAITING_FOR_LABEL',
          metrics: {
            stageAgeMinutes: roundNonNegative(reason.evidence.stageAgeMinutes),
            isLabelVerifying: Boolean(reason.evidence.isLabelVerifying),
          },
        });
        break;
      case 'SHORT_TIME_TO_CUTOFF':
      case 'COHORT_DURATION_PRESSURE': {
        const minutesRemaining = roundNonNegative(
          reason.evidence.minutesRemaining,
        );
        const p50 = reason.evidence.p50Minutes;
        const p80 = reason.evidence.p80Minutes;
        const hasP50 = isPositiveFinite(p50);
        const hasP80 = isPositiveFinite(p80);
        pushUnique({
          factId: 'TIME_REMAINING',
          kind: 'SCORE_DRIVER',
          reasonCode: reason.code,
          metrics: { minutesRemaining },
        });
        if (hasP50 || hasP80) {
          pushUnique({
            factId: 'COHORT_BENCHMARK',
            kind: 'SCORE_DRIVER',
            reasonCode: reason.code,
            metrics: {
              ...(hasP50 ? { p50Minutes: roundNonNegative(p50) } : {}),
              ...(hasP80 ? { p80Minutes: roundNonNegative(p80) } : {}),
            },
          });
        } else if (reason.code === 'COHORT_DURATION_PRESSURE') {
          pushUnique({
            factId: 'BENCHMARK_MISSING',
            kind: 'MISSING_REFERENCE',
            reasonCode: 'COHORT_DURATION_PRESSURE',
            metrics: { minutesRemaining },
          });
        }
        break;
      }
      case 'STAGE_AGE_ELEVATED':
        pushUnique({
          factId: 'STAGE_AGE_ELEVATED',
          kind: 'SCORE_DRIVER',
          reasonCode: 'STAGE_AGE_ELEVATED',
          metrics: {
            stageAgeMinutes: roundNonNegative(reason.evidence.stageAgeMinutes),
            stage: reason.evidence.stage,
          },
        });
        break;
      case 'PICK_REMAINING':
        pushUnique({
          factId: 'PICK_REMAINING',
          kind: 'SCORE_DRIVER',
          reasonCode: 'PICK_REMAINING',
          metrics: {
            remainingPickQty: roundNonNegative(
              reason.evidence.remainingPickQty,
            ),
            distinctSkuCount: roundNonNegative(
              reason.evidence.distinctSkuCount,
            ),
          },
        });
        break;
      case 'PICK_BACKLOG_HIGH':
        pushUnique({
          factId: 'STAGE_QUEUE_LOAD',
          kind: 'SCORE_DRIVER',
          reasonCode: 'PICK_BACKLOG_HIGH',
          metrics: {
            stageOtherParcelsCount: roundNonNegative(
              reason.evidence.stageOtherParcelsCount,
            ),
            warehouseTotalActiveCount: roundNonNegative(
              reason.evidence.warehouseTotalActiveCount,
            ),
          },
        });
        break;
      case 'WAREHOUSE_CONGESTION':
        pushUnique({
          factId: 'WAREHOUSE_THROUGHPUT_LOAD',
          kind: 'SCORE_DRIVER',
          reasonCode: 'WAREHOUSE_CONGESTION',
          metrics: {
            warehouseTotalActiveCount: roundNonNegative(
              reason.evidence.warehouseTotalActiveCount,
            ),
            handoversLast60mCount: roundNonNegative(
              reason.evidence.handoversLast60mCount,
            ),
          },
        });
        break;
    }
  }

  return facts;
}

function getFact<T extends FulfillmentSlaRiskFactId>(
  facts: readonly FulfillmentSlaRiskExplanationFact[],
  factId: T,
): Extract<FulfillmentSlaRiskExplanationFact, { factId: T }> | undefined {
  return facts.find(
    (fact): fact is Extract<FulfillmentSlaRiskExplanationFact, { factId: T }> =>
      fact.factId === factId,
  );
}

/**
 * Quantitative grounding guard (G1): prevents templates claiming "tight time / gấp",
 * "long wait / chờ lâu", or "congested queue / hàng chờ đông" unless verified metrics support it.
 */
function templatePassesQuantitativeGate(
  spec: ExplanationTemplateSpec,
  facts: readonly FulfillmentSlaRiskExplanationFact[],
): boolean {
  const timeFact = getFact(facts, 'TIME_REMAINING');
  const benchFact = getFact(facts, 'COHORT_BENCHMARK');
  const missingBench = getFact(facts, 'BENCHMARK_MISSING');
  const ageFact = getFact(facts, 'STAGE_AGE_ELEVATED');
  const pickFact = getFact(facts, 'PICK_REMAINING');
  const queueFact = getFact(facts, 'STAGE_QUEUE_LOAD');
  const whFact = getFact(facts, 'WAREHOUSE_THROUGHPUT_LOAD');

  const hasElevatedAge =
    ageFact !== undefined &&
    ageFact.metrics.stageAgeMinutes >= ELEVATED_STAGE_AGE_MIN;
  const hasHighQueue =
    (queueFact !== undefined &&
      (queueFact.metrics.stageOtherParcelsCount >= HIGH_STAGE_QUEUE_MIN ||
        queueFact.metrics.warehouseTotalActiveCount >=
          HIGH_WAREHOUSE_ACTIVE_MIN)) ||
    (whFact !== undefined &&
      whFact.metrics.warehouseTotalActiveCount >= HIGH_WAREHOUSE_ACTIVE_MIN);
  const hasPickWorkload =
    pickFact !== undefined && pickFact.metrics.remainingPickQty >= 1;

  const benchUpper =
    benchFact?.metrics.p80Minutes ?? benchFact?.metrics.p50Minutes;

  switch (spec.gate) {
    case 'NONE':
      return true;
    case 'TIME_PRESSURE': {
      if (!timeFact) return false;
      const rem = timeFact.metrics.minutesRemaining;
      if (isPositiveFinite(benchUpper)) {
        return rem < benchUpper;
      }
      return rem <= FALLBACK_TIGHT_TIME_MIN;
    }
    case 'BENCHMARK_PRESSURE': {
      if (!timeFact || !benchFact || !isPositiveFinite(benchUpper)) {
        return false;
      }
      return timeFact.metrics.minutesRemaining <= Math.round(benchUpper * 1.25);
    }
    case 'PICK_WORKLOAD':
      return hasPickWorkload;
    case 'QUEUE_OR_AGE_PRESSURE':
      return hasElevatedAge || hasHighQueue;
    case 'WORKLOAD_OR_QUEUE_PRESSURE':
      return hasPickWorkload || hasElevatedAge || hasHighQueue;
    case 'MISSING_BENCHMARK':
      return Boolean(timeFact && missingBench && !benchFact);
  }
}

function templateSatisfiedByFactIds(
  spec: ExplanationTemplateSpec,
  factIdSet: ReadonlySet<FulfillmentSlaRiskFactId>,
  facts: readonly FulfillmentSlaRiskExplanationFact[],
): boolean {
  for (const required of spec.requiredFactIds) {
    if (!factIdSet.has(required)) return false;
  }
  if (spec.anyOfFactIds && spec.anyOfFactIds.length > 0) {
    if (!spec.anyOfFactIds.some((candidate) => factIdSet.has(candidate))) {
      return false;
    }
  }
  return templatePassesQuantitativeGate(spec, facts);
}

function fallbackTemplateForRecommendation(
  recommendationCode: FulfillmentSlaRiskRecommendationCode,
): ExplanationTemplateSpec {
  const candidates = FULFILLMENT_SLA_RISK_EXPLANATION_TEMPLATES.filter(
    (item) => item.recommendationCode === recommendationCode,
  );
  const last =
    candidates.at(-1) ?? FULFILLMENT_SLA_RISK_EXPLANATION_TEMPLATES[0];
  if (!last) {
    throw new Error('No fulfillment SLA risk explanation templates configured');
  }
  return last;
}

function chooseDefaultFactIds(
  spec: ExplanationTemplateSpec,
  candidateFacts: readonly FulfillmentSlaRiskExplanationFact[],
): FulfillmentSlaRiskFactId[] {
  const chosen: FulfillmentSlaRiskFactId[] = [];
  const availableIds = new Set(candidateFacts.map((fact) => fact.factId));
  const addIfPresent = (id: FulfillmentSlaRiskFactId): void => {
    if (chosen.length >= 2 || chosen.includes(id) || !availableIds.has(id)) {
      return;
    }
    chosen.push(id);
  };

  for (const req of spec.requiredFactIds) {
    addIfPresent(req);
  }
  if (spec.anyOfFactIds) {
    for (const candidate of spec.anyOfFactIds) {
      if (availableIds.has(candidate)) {
        addIfPresent(candidate);
        break;
      }
    }
  }
  for (const fact of candidateFacts) {
    if (chosen.length >= 2) break;
    if (
      fact.factId === 'BENCHMARK_MISSING' &&
      chosen.includes('TIME_REMAINING')
    ) {
      continue;
    }
    addIfPresent(fact.factId);
  }
  return chosen;
}

function defaultActionTypeForRecommendation(
  recommendationCode: FulfillmentSlaRiskRecommendationCode,
  stage: FulfillmentSlaRiskStage,
): FulfillmentSlaRiskCandidateAction {
  switch (recommendationCode) {
    case 'CHECK_PICK_SHORTAGE':
      return 'VIEW_OPEN_SHORTAGE';
    case 'CHECK_RESERVATION':
      return 'CHECK_RESERVATION';
    case 'CHECK_DISPATCH_FAILURE':
      return 'CHECK_DISPATCH_FAILURE';
    case 'CHECK_LABEL_VERIFICATION':
      return 'CHECK_LABEL_VERIFICATION';
    case 'REVIEW_PICK_BACKLOG':
      return stage === 'PICKING'
        ? 'CHECK_PICK_PROGRESS'
        : 'REVIEW_PICK_BACKLOG';
    case 'REVIEW_PACK_QUEUE':
      return 'REVIEW_PACK_QUEUE';
    case 'REVIEW_HANDOVER_QUEUE':
      return 'REVIEW_HANDOVER_QUEUE';
  }
}

function defaultTargetForStage(
  stage: FulfillmentSlaRiskStage,
  recommendationCode: FulfillmentSlaRiskRecommendationCode,
  fulfillmentOrderId?: string,
): FulfillmentSlaRiskVerifiedTarget | undefined {
  if (stage === 'PICKING') {
    return { kind: 'picking_waves_list' };
  }
  if (stage === 'WAITING_PICK') {
    return { kind: 'picking_backlog' };
  }
  if (recommendationCode === 'CHECK_DISPATCH_FAILURE') {
    return { kind: 'shipments_list' };
  }
  if (stage === 'WAITING_PACK' || stage === 'WAITING_LABEL') {
    return fulfillmentOrderId
      ? { kind: 'packing_parcel', fulfillmentOrderId }
      : undefined;
  }
  if (stage === 'WAITING_HANDOVER') {
    return fulfillmentOrderId
      ? { kind: 'handover_parcel', fulfillmentOrderId }
      : undefined;
  }
  return undefined;
}

function buildCandidate(input: {
  readonly candidateId: string;
  readonly actionType: FulfillmentSlaRiskCandidateAction;
  readonly recommendationCode: FulfillmentSlaRiskRecommendationCode;
  readonly candidateFacts: readonly FulfillmentSlaRiskExplanationFact[];
  readonly summaryMetrics?: Readonly<Record<string, number>>;
  readonly target?: FulfillmentSlaRiskVerifiedTarget;
}): FulfillmentSlaRiskActionCandidate {
  const factIdSet = new Set(input.candidateFacts.map((fact) => fact.factId));
  let allowedTemplates = FULFILLMENT_SLA_RISK_EXPLANATION_TEMPLATES.filter(
    (spec) =>
      spec.recommendationCode === input.recommendationCode &&
      templateSatisfiedByFactIds(spec, factIdSet, input.candidateFacts),
  );
  if (allowedTemplates.length === 0) {
    allowedTemplates = [
      fallbackTemplateForRecommendation(input.recommendationCode),
    ];
  }
  const defaultSpec =
    allowedTemplates[0] ??
    fallbackTemplateForRecommendation(input.recommendationCode);
  const defaultFactIds = chooseDefaultFactIds(
    defaultSpec,
    input.candidateFacts,
  );

  return {
    candidateId: input.candidateId,
    actionType: input.actionType,
    recommendationCode: input.recommendationCode,
    factIds: input.candidateFacts.map((f) => f.factId),
    allowedTemplates,
    defaultFactIds,
    defaultTemplateId: defaultSpec.templateId,
    ...(input.summaryMetrics ? { summaryMetrics: input.summaryMetrics } : {}),
    ...(input.target ? { target: input.target } : {}),
  };
}

/**
 * Builds the deterministic fact inventory, finite server-verified action candidates,
 * quantitative-gated allowed templates, and safe default selection for one scored parcel.
 *
 * Candidate policy:
 * - For `PICKING` parcels with verified live picking targets, derives candidates strictly from live
 *   open shortage lines and unblocked incomplete pick lines (emitting both when both exist).
 * - Enables token-structured Gemini phrasing (`canUseGemini`) across all stages and risk tiers
 *   whenever at least one verified candidate and verified fact exist.
 * - Zero PII, order codes, SKUs, bin codes, or internal UUIDs enter provider candidate payloads.
 */
export function buildFulfillmentSlaRiskExplanationPlan(input: {
  readonly stage: FulfillmentSlaRiskStage;
  readonly tier?: FulfillmentSlaRiskTier;
  readonly recommendationCode: FulfillmentSlaRiskRecommendationCode;
  readonly reasons: readonly FulfillmentSlaRiskReason[];
  readonly fulfillmentOrderId?: string;
  readonly pickingTargets?: PickingTargetsSnapshot | null;
}): FulfillmentSlaRiskExplanationPlan | null {
  const facts = [...extractFulfillmentSlaRiskFacts(input.reasons)];
  const picking = input.pickingTargets ?? null;
  const candidates: FulfillmentSlaRiskActionCandidate[] = [];

  // H3: If live picking projection explicitly confirms the parcel left PICKING scope
  // (e.g. already handed over, packed, or cancelled), NEVER reconstruct stale snapshot actions!
  if (input.stage === 'PICKING' && picking !== null && !picking.eligible) {
    return null;
  }

  if (input.stage === 'PICKING' && picking?.eligible) {
    const hasShortage = picking.shortageLines.length > 0;
    const hasUnblocked = picking.unblockedPickLines.length > 0;

    // H3: When live picking projection confirms NO open shortages remain, strip any stale
    // OPEN_PICK_SHORTAGE snapshot fact so closed shortages can never resurface as live evidence.
    if (!hasShortage) {
      for (let i = facts.length - 1; i >= 0; i -= 1) {
        if (facts[i]?.factId === 'OPEN_PICK_SHORTAGE') {
          facts.splice(i, 1);
        }
      }
    }

    const shortageTotalRemaining = picking.shortageLines.reduce(
      (sum, l) => sum + Math.max(0, roundNonNegative(l.remainingQty)),
      0,
    );
    const unblockedTotalRemaining = picking.unblockedPickLines.reduce(
      (sum, l) => sum + Math.max(0, roundNonNegative(l.remainingQty)),
      0,
    );
    const unblockedDistinctSkus = new Set(
      picking.unblockedPickLines.map((l) => l.sku),
    ).size;

    if (hasShortage && !facts.some((f) => f.factId === 'OPEN_PICK_SHORTAGE')) {
      facts.unshift({
        factId: 'OPEN_PICK_SHORTAGE',
        kind: 'BLOCKER_EVENT',
        reasonCode: 'OPEN_PICK_SHORTAGE',
        metrics: {
          remainingPickQty: shortageTotalRemaining + unblockedTotalRemaining,
        },
      });
    }
    if (hasUnblocked && !facts.some((f) => f.factId === 'PICK_REMAINING')) {
      facts.push({
        factId: 'PICK_REMAINING',
        kind: 'SCORE_DRIVER',
        reasonCode: 'PICK_REMAINING',
        metrics: {
          remainingPickQty: unblockedTotalRemaining,
          distinctSkuCount: Math.max(1, unblockedDistinctSkus),
        },
      });
    }

    const shortageLine = picking.shortageLines[0];
    if (hasShortage && shortageLine) {
      const shortageTarget: FulfillmentSlaRiskVerifiedTarget =
        shortageLine.exceptionId
          ? {
              kind: 'picking_shortage_line',
              waveId: shortageLine.waveId,
              waveCode: shortageLine.waveCode,
              lineId: shortageLine.lineId,
              exceptionId: shortageLine.exceptionId,
            }
          : {
              kind: 'picking_wave',
              waveId: shortageLine.waveId,
              waveCode: shortageLine.waveCode,
            };

      const shortageCandidateFacts = facts.filter(
        (f) => f.factId !== 'RESERVATION_ISSUE',
      );
      candidates.push(
        buildCandidate({
          candidateId: `C${candidates.length + 1}`,
          actionType: 'VIEW_OPEN_SHORTAGE',
          recommendationCode: 'CHECK_PICK_SHORTAGE',
          candidateFacts: shortageCandidateFacts,
          summaryMetrics: {
            shortageLineCount: picking.shortageLines.length,
            shortageRemainingQty: shortageTotalRemaining,
          },
          target: shortageTarget,
        }),
      );
    }

    const progressLine = picking.unblockedPickLines[0];
    if (hasUnblocked && progressLine) {
      const progressCandidateFacts = facts.filter(
        (f) =>
          f.factId !== 'OPEN_PICK_SHORTAGE' && f.factId !== 'RESERVATION_ISSUE',
      );
      candidates.push(
        buildCandidate({
          candidateId: `C${candidates.length + 1}`,
          actionType: 'CHECK_PICK_PROGRESS',
          recommendationCode: 'REVIEW_PICK_BACKLOG',
          candidateFacts: progressCandidateFacts,
          summaryMetrics: {
            unblockedLineCount: picking.unblockedPickLines.length,
            unblockedRemainingQty: unblockedTotalRemaining,
          },
          target: {
            kind: 'picking_progress_line',
            waveId: progressLine.waveId,
            waveCode: progressLine.waveCode,
            lineId: progressLine.lineId,
          },
        }),
      );
    }

    // H3: Parcel is still eligible in PICKING, but neither open shortages nor open unblocked
    // pick lines remain (e.g., shortage just closed). Emit ONE neutral wave/list candidate
    // instead of reconstructing stale CHECK_PICK_SHORTAGE from snapshot reasons!
    if (candidates.length === 0) {
      const neutralTarget: FulfillmentSlaRiskVerifiedTarget =
        picking.activeWaveId && picking.activeWaveCode
          ? {
              kind: 'picking_wave',
              waveId: picking.activeWaveId,
              waveCode: picking.activeWaveCode,
            }
          : { kind: 'picking_waves_list' };
      const isReservationFallback =
        input.recommendationCode === 'CHECK_RESERVATION' &&
        facts.some((f) => f.factId === 'RESERVATION_ISSUE');
      candidates.push(
        buildCandidate({
          candidateId: 'C1',
          actionType: isReservationFallback
            ? 'CHECK_RESERVATION'
            : 'CHECK_PICK_PROGRESS',
          recommendationCode: isReservationFallback
            ? 'CHECK_RESERVATION'
            : 'REVIEW_PICK_BACKLOG',
          candidateFacts: facts,
          target: neutralTarget,
        }),
      );
    }
  }

  if (candidates.length === 0) {
    const actionType = defaultActionTypeForRecommendation(
      input.recommendationCode,
      input.stage,
    );
    const target = defaultTargetForStage(
      input.stage,
      input.recommendationCode,
      input.fulfillmentOrderId,
    );
    candidates.push(
      buildCandidate({
        candidateId: 'C1',
        actionType,
        recommendationCode: input.recommendationCode,
        candidateFacts: facts,
        target,
      }),
    );
  }

  const defaultCandidate = candidates[0];
  if (!defaultCandidate) {
    throw new Error('No fulfillment SLA risk action candidates built');
  }
  // Enable token-structured Gemini phrasing (`advicePattern` with {{action}} & {{reason}} tokens
  // filled deterministically by ORCA) whenever at least one verified candidate and fact exist.
  const canUseGemini = candidates.length >= 1 && facts.length > 0;

  return {
    stage: input.stage,
    facts,
    candidates,
    defaultSelection: {
      candidateId: defaultCandidate.candidateId,
      factIds: defaultCandidate.defaultFactIds,
      explanationTemplateId: defaultCandidate.defaultTemplateId,
      recommendationCode: defaultCandidate.recommendationCode,
    },
    canUseGemini,
  };
}

const REQUIRED_SELECTION_KEYS = [
  'candidateId',
  'factIds',
  'explanationTemplateId',
  'recommendationCode',
] as const;
const ALLOWED_SELECTION_KEYS = new Set<string>([
  ...REQUIRED_SELECTION_KEYS,
  'advicePattern',
]);

const ADVICE_ACTION_TOKEN = '{{action}}' as const;
const ADVICE_REASON_TOKEN = '{{reason}}' as const;

const ADVICE_PATTERN_MIN_LENGTH = 18;
const ADVICE_PATTERN_MAX_LENGTH = 160;
const ADVICE_WRAPPER_MAX_LENGTH = 90;
const ADVICE_UNSAFE_FORMAT =
  /(https?:\/\/|[<>{}`]|\*\*|\r|\n|^[-*•]\s|[\p{Cc}])/u;
const ADVICE_FORBIDDEN_CLAIMS =
  /(thiếu nhân viên|nhân viên chậm|chắc chắn|tuyệt đối|understaffed|slow worker|guaranteed|certainly|definitely)/i;
const ADVICE_FORBIDDEN_VI_LOANWORDS =
  /\b(pick|picking|putback|putaway|wave|booking|retry|reservation|manager|staff|admin|cut-off|cutoff|downtime|barcode|snapshot|payload|quarantine|sellable|QC|ASN|SKU)\b/i;
// High #1 + Medium #1: Wrapper text authored by Gemini outside {{action}} and {{reason}} MUST NOT
// introduce conflicting warehouse actions, stages, bypass/mutation directives, or time/quantity units.
const ADVICE_WRAPPER_FORBIDDEN_DIRECTIVES_VI =
  /(bỏ qua|lờ đi|xác nhận|duyệt|hủy|thay lô|đóng phiếu|bỏ phiếu|chuyển trạng thái|không cần|đừng|đóng gói|bàn giao|vận đơn|dán nhãn|tạo nhãn|xác minh nhãn|phiếu báo thiếu|báo thiếu|giữ tồn|lấy hàng|soạn hàng|hạn bàn giao|quá hạn|phút|giờ|tiếng|ngày|sản phẩm|mã hàng|phần trăm)/iu;
const ADVICE_WRAPPER_FORBIDDEN_DIRECTIVES_EN =
  /\b(ignore|skip|bypass|confirm|approve|cancel|replace|close|override|avoid|don't|do\s+not|pack|packing|handover|hand\s+over|shipment|shipments|label|shortage|reservation|picking|cutoff|cut-off|overdue|deadline|minute|minutes|min|hour|hours|hr|hrs|day|days|unit|units|item|items|sku|skus|percent)\b/i;
const VI_DIACRITIC_PATTERN =
  /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/i;
const EN_COMMON_WRAPPER_WORDS =
  /\b(you|should|can|please|first|next|check|review|open|before|this|parcel|for|the|to|and|with|is|are|it)\b/i;
const VI_ASCII_WRAPPER_WORDS =
  /\b(ban|nen|truoc|kiem|tra|kien|hang|nhe|vui|long|hay)\b/i;

export interface AdviceValidationOptions {
  readonly locale?: FulfillmentSlaRiskExplanationLocale;
}

/**
 * High #1 + Medium #1 + Section 2:
 * Strictly validates Gemini's token-structured phrasing pattern (`advicePattern`):
 * - Must contain `{{action}}` EXACTLY ONCE and `{{reason}}` EXACTLY ONCE (no other braces/tokens).
 * - Must contain ZERO digits (prevents invented quantities, unit swaps, and frozen countdowns).
 * - Wrapper text outside the two tokens must be 1-2 short natural sentences in the requested locale,
 *   free of conflicting stages/actions/bypass verbs/time or quantity units/loanwords/unsafe markup.
 * ORCA deterministically interpolates the server-verified action phrase and reason sentence at render time.
 */
export function validateGroundedAdvicePattern(
  rawPattern: unknown,
  options?: AdviceValidationOptions,
): string | null {
  if (typeof rawPattern !== 'string') return null;
  const normalized = rawPattern.replace(/[ \t]+/g, ' ').trim();
  if (
    normalized.length < ADVICE_PATTERN_MIN_LENGTH ||
    normalized.length > ADVICE_PATTERN_MAX_LENGTH
  ) {
    return null;
  }
  if (/\d/.test(normalized)) {
    return null;
  }

  const actionMatches = normalized.match(/\{\{action\}\}/g);
  const reasonMatches = normalized.match(/\{\{reason\}\}/g);
  if (actionMatches?.length !== 1 || reasonMatches?.length !== 1) {
    return null;
  }

  const wrapper = normalized
    .replace(ADVICE_ACTION_TOKEN, ' ')
    .replace(ADVICE_REASON_TOKEN, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (
    wrapper.length === 0 ||
    wrapper.length > ADVICE_WRAPPER_MAX_LENGTH ||
    ADVICE_UNSAFE_FORMAT.test(wrapper) ||
    ADVICE_FORBIDDEN_CLAIMS.test(wrapper) ||
    ADVICE_WRAPPER_FORBIDDEN_DIRECTIVES_VI.test(wrapper) ||
    ADVICE_WRAPPER_FORBIDDEN_DIRECTIVES_EN.test(wrapper)
  ) {
    return null;
  }

  const letterCount = (wrapper.match(/\p{L}/gu) ?? []).length;
  if (letterCount < 3) {
    return null;
  }

  // Enforce 1-2 short sentences once tokens are substituted with placeholder words.
  const sentenceProbe = normalized
    .replace(ADVICE_ACTION_TOKEN, 'action')
    .replace(ADVICE_REASON_TOKEN, 'reason');
  const sentences = sentenceProbe
    .split(/[.!?]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  if (sentences.length < 1 || sentences.length > 2) {
    return null;
  }

  if (options?.locale === 'vi') {
    if (
      ADVICE_FORBIDDEN_VI_LOANWORDS.test(wrapper) ||
      EN_COMMON_WRAPPER_WORDS.test(wrapper) ||
      !VI_DIACRITIC_PATTERN.test(wrapper)
    ) {
      return null;
    }
  } else if (options?.locale === 'en') {
    if (
      !/[a-z]/i.test(wrapper) ||
      VI_DIACRITIC_PATTERN.test(wrapper) ||
      VI_ASCII_WRAPPER_WORDS.test(wrapper)
    ) {
      return null;
    }
  }

  return normalized;
}

/**
 * Strictly validates an untrusted structured selection (e.g., from Gemini) against the parcel's
 * verified plan (H2 + G1 + Token-Structured Advice Pattern):
 * - Rejects `summaryText`, legacy free-text `adviceText`, and any unknown extra field strictly.
 * - `candidateId` MUST exist in `plan.candidates`.
 * - `recommendationCode` MUST match that candidate's server-verified `recommendationCode`.
 * - `explanationTemplateId` MUST belong to THAT candidate's quantitative-gated `allowedTemplates`.
 * - `factIds` (1..2 unique) MUST belong to THAT candidate's verified `factIds` AND satisfy the
 *   template's `requiredFactIds` (retaining confirmed blockers!) and `anyOfFactIds`.
 * - Optional `advicePattern` MUST pass strict `{{action}}` + `{{reason}}` token, zero-digit,
 *   anti-contradiction, and locale validation.
 */
export function validateFulfillmentSlaRiskExplanationSelection(
  raw: unknown,
  plan: {
    readonly facts: readonly FulfillmentSlaRiskExplanationFact[];
    readonly candidates: readonly {
      readonly candidateId: string;
      readonly recommendationCode: FulfillmentSlaRiskRecommendationCode;
      readonly factIds: readonly FulfillmentSlaRiskFactId[];
      readonly allowedTemplates: readonly ExplanationTemplateSpec[];
    }[];
  },
  options?: AdviceValidationOptions,
): FulfillmentSlaRiskExplanationSelection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (
    keys.some((key) => !ALLOWED_SELECTION_KEYS.has(key)) ||
    REQUIRED_SELECTION_KEYS.some((key) => !(key in obj))
  ) {
    return null;
  }

  const candidateId = obj['candidateId'];
  if (typeof candidateId !== 'string') return null;
  const matchedCandidate = plan.candidates.find(
    (cand) => cand.candidateId === candidateId,
  );
  if (!matchedCandidate) return null;

  if (obj['recommendationCode'] !== matchedCandidate.recommendationCode) {
    return null;
  }

  const templateId = obj['explanationTemplateId'];
  if (typeof templateId !== 'string') return null;
  const matchedTemplate = matchedCandidate.allowedTemplates.find(
    (spec) => spec.templateId === templateId,
  );
  if (!matchedTemplate) return null;

  let validatedAdvicePattern: string | undefined;
  if ('advicePattern' in obj && obj['advicePattern'] !== undefined) {
    const checked = validateGroundedAdvicePattern(
      obj['advicePattern'],
      options,
    );
    if (!checked) return null;
    validatedAdvicePattern = checked;
  }

  const rawFactIds = obj['factIds'];
  if (!Array.isArray(rawFactIds)) return null;
  const candidateFactSet = new Set(matchedCandidate.factIds);
  const candidateFacts = plan.facts.filter((f) =>
    candidateFactSet.has(f.factId),
  );

  if (candidateFacts.length === 0) {
    return rawFactIds.length === 0
      ? {
          candidateId: matchedCandidate.candidateId,
          factIds: [],
          explanationTemplateId: matchedTemplate.templateId,
          recommendationCode: matchedCandidate.recommendationCode,
          ...(validatedAdvicePattern
            ? { advicePattern: validatedAdvicePattern }
            : {}),
        }
      : null;
  }

  if (rawFactIds.length < 1 || rawFactIds.length > 2) return null;
  const uniqueFactIds: FulfillmentSlaRiskFactId[] = [];
  for (const item of rawFactIds) {
    if (typeof item !== 'string') return null;
    if (!candidateFactSet.has(item as FulfillmentSlaRiskFactId)) return null;
    const typed = item as FulfillmentSlaRiskFactId;
    if (uniqueFactIds.includes(typed)) return null;
    uniqueFactIds.push(typed);
  }

  const selectedSet = new Set(uniqueFactIds);
  if (
    !templateSatisfiedByFactIds(matchedTemplate, selectedSet, candidateFacts)
  ) {
    return null;
  }

  return {
    candidateId: matchedCandidate.candidateId,
    factIds: uniqueFactIds,
    explanationTemplateId: matchedTemplate.templateId,
    recommendationCode: matchedCandidate.recommendationCode,
    ...(validatedAdvicePattern
      ? { advicePattern: validatedAdvicePattern }
      : {}),
  };
}
