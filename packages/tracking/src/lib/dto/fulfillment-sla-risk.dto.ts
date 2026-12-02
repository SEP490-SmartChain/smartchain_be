import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';

import {
  FULFILLMENT_SLA_RISK_CANDIDATE_ACTIONS,
  FULFILLMENT_SLA_RISK_EXPLANATION_LOCALES,
  FULFILLMENT_SLA_RISK_EXPLANATION_SOURCES,
  FULFILLMENT_SLA_RISK_EXPLANATION_TEMPLATE_IDS,
  FULFILLMENT_SLA_RISK_FACT_IDS,
  FULFILLMENT_SLA_RISK_FACT_KINDS,
  FULFILLMENT_SLA_RISK_REASON_CODES,
  FULFILLMENT_SLA_RISK_RECOMMENDATION_CODES,
  FULFILLMENT_SLA_RISK_SOURCES,
  FULFILLMENT_SLA_RISK_STAGES,
  FULFILLMENT_SLA_RISK_TIERS,
  i18nMessage,
  type FulfillmentSlaRiskCandidateAction,
  type FulfillmentSlaRiskExplanationFact,
  type FulfillmentSlaRiskExplanationLocale,
  type FulfillmentSlaRiskExplanationSource,
  type FulfillmentSlaRiskExplanationTemplateId,
  type FulfillmentSlaRiskFactId,
  type FulfillmentSlaRiskFactKind,
  type FulfillmentSlaRiskReason,
  type FulfillmentSlaRiskReasonCode,
  type FulfillmentSlaRiskRecommendationCode,
  type FulfillmentSlaRiskSource,
  type FulfillmentSlaRiskStage,
  type FulfillmentSlaRiskTier,
  type FulfillmentSlaRiskVerifiedTarget,
} from '@orca/shared';

const ISO_DATETIME_WITH_TIMEZONE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export const FULFILLMENT_SLA_RISK_STATES = [
  'DISABLED',
  'WARMING_UP',
  'READY',
  'INSUFFICIENT_DATA',
  'STALE',
  'MODEL_UNAVAILABLE',
] as const;

export type FulfillmentSlaRiskState =
  (typeof FULFILLMENT_SLA_RISK_STATES)[number];

export class FulfillmentSlaRiskQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  warehouseId!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(50, { message: i18nMessage('validation.maximum', { max: 50 }) })
  limit = 20;

  @ApiPropertyOptional({
    default: false,
    description:
      'Opt-in flag to include verified deep-link targets on each risk item while preserving backward compatibility for strict older clients.',
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === true || value === 'true'
      ? true
      : value === false || value === 'false'
        ? false
        : value,
  )
  @IsBoolean()
  includeTargets?: boolean;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  sellerId?: string;
}

export class FulfillmentSlaRiskCoverageViewDto {
  @ApiProperty() eligible!: number;
  @ApiProperty() scored!: number;
  @ApiProperty() missingCalendar!: number;
  @ApiProperty() unsupported!: number;
  @ApiProperty() blocked!: number;
  @ApiProperty() insufficientData!: number;
  @ApiProperty() activeOver30Days!: number;
  @ApiProperty() invalidatedSinceAsOf!: number;
}

export class FulfillmentSlaRiskSummaryViewDto {
  @ApiProperty() validTotal!: number;
  @ApiProperty() highCount!: number;
  @ApiProperty() mediumCount!: number;
  @ApiProperty() lowCount!: number;
  @ApiProperty({ nullable: true, enum: FULFILLMENT_SLA_RISK_STAGES })
  topHighStage!: FulfillmentSlaRiskStage | null;
  @ApiProperty() topHighStageCount!: number;
}

export class FulfillmentSlaRiskReasonViewDto {
  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_REASON_CODES })
  code!: FulfillmentSlaRiskReasonCode;

  @ApiProperty({ type: 'object', additionalProperties: true })
  evidence!: FulfillmentSlaRiskReason['evidence'];
}

export class FulfillmentSlaRiskItemViewDto {
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty() orderCode!: string;
  @ApiProperty({ minimum: 1 }) parcelNo!: number;
  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_STAGES })
  stage!: FulfillmentSlaRiskStage;
  @ApiProperty({ format: 'date-time' }) deadlineAt!: string;
  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_TIERS })
  tier!: FulfillmentSlaRiskTier;
  @ApiProperty({ nullable: true, minimum: 0, maximum: 1 })
  probability!: number | null;
  @ApiProperty({ type: [FulfillmentSlaRiskReasonViewDto] })
  reasons!: FulfillmentSlaRiskReason[];
  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_RECOMMENDATION_CODES })
  recommendationCode!: FulfillmentSlaRiskRecommendationCode;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  target?: FulfillmentSlaRiskVerifiedTarget | null;
  @ApiPropertyOptional({
    nullable: true,
    description:
      'Opaque MD5 fingerprint across all live picking lines (including alternates) when includeTargets=true.',
  })
  targetStateToken?: string | null;
}

export class FulfillmentSlaRiskViewDto {
  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_STATES })
  state!: FulfillmentSlaRiskState;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseTimeZone!: string;
  @ApiProperty({ nullable: true, format: 'date-time' }) asOf!: string | null;
  @ApiProperty({ nullable: true, format: 'date-time' })
  validUntil!: string | null;
  @ApiProperty({ nullable: true, enum: FULFILLMENT_SLA_RISK_SOURCES })
  source!: FulfillmentSlaRiskSource | null;
  @ApiProperty({ nullable: true }) modelVersion!: string | null;
  @ApiProperty({ nullable: true, type: FulfillmentSlaRiskCoverageViewDto })
  coverage!: FulfillmentSlaRiskCoverageViewDto | null;
  @ApiProperty({ nullable: true, type: FulfillmentSlaRiskSummaryViewDto })
  summary!: FulfillmentSlaRiskSummaryViewDto | null;
  @ApiProperty() hasMore!: boolean;
  @ApiProperty({ type: [FulfillmentSlaRiskItemViewDto] })
  risks!: FulfillmentSlaRiskItemViewDto[];
}

export class FulfillmentSlaRiskExplanationQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  warehouseId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  sellerId?: string;
}

export class FulfillmentSlaRiskExplanationRequestDto {
  @ApiProperty({
    format: 'date-time',
    description:
      'ISO-8601 timestamp with explicit timezone offset matching snapshot asOf',
  })
  @IsString({ message: i18nMessage('validation.isoDate') })
  @Matches(ISO_DATETIME_WITH_TIMEZONE, {
    message: i18nMessage('validation.isoDate'),
  })
  asOf!: string;

  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_EXPLANATION_LOCALES })
  @IsIn(FULFILLMENT_SLA_RISK_EXPLANATION_LOCALES, {
    message: i18nMessage('validation.enum'),
  })
  locale!: FulfillmentSlaRiskExplanationLocale;

  @ApiPropertyOptional({
    default: false,
    description:
      'When true, bypasses the cached phrasing for this parcel to generate a fresh grounded wording from Gemini.',
  })
  @IsOptional()
  @IsBoolean()
  regenerate?: boolean;
}

export class FulfillmentSlaRiskExplanationFactViewDto {
  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_FACT_IDS })
  factId!: FulfillmentSlaRiskFactId;

  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_FACT_KINDS })
  kind!: FulfillmentSlaRiskFactKind;

  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_REASON_CODES })
  reasonCode!: FulfillmentSlaRiskReasonCode;

  @ApiProperty({ type: 'object', additionalProperties: true })
  metrics!: FulfillmentSlaRiskExplanationFact['metrics'];
}

export class FulfillmentSlaRiskExplanationViewDto {
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ format: 'date-time' }) asOf!: string;
  @ApiProperty({ format: 'date-time' }) validUntil!: string;
  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_EXPLANATION_LOCALES })
  locale!: FulfillmentSlaRiskExplanationLocale;
  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_EXPLANATION_SOURCES })
  source!: FulfillmentSlaRiskExplanationSource;
  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_EXPLANATION_TEMPLATE_IDS })
  explanationTemplateId!: FulfillmentSlaRiskExplanationTemplateId;
  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_RECOMMENDATION_CODES })
  recommendationCode!: FulfillmentSlaRiskRecommendationCode;
  @ApiProperty({ enum: FULFILLMENT_SLA_RISK_CANDIDATE_ACTIONS })
  candidateAction!: FulfillmentSlaRiskCandidateAction;
  @ApiProperty({ minimum: 1 })
  candidatesCount!: number;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  target?: FulfillmentSlaRiskVerifiedTarget | null;
  @ApiPropertyOptional({
    nullable: true,
    description:
      'Optional token-structured phrasing pattern authored by Gemini containing {{action}} and {{reason}} placeholders filled deterministically by ORCA.',
  })
  advicePattern?: string | null;
  @ApiProperty({ type: [FulfillmentSlaRiskExplanationFactViewDto] })
  facts!: FulfillmentSlaRiskExplanationFact[];
}
