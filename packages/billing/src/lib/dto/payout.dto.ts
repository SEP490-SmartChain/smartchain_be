import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { InvoiceTargetQueryDto } from './invoice-query.dto';

export class PayoutQueryDto extends InvoiceTargetQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  cursor?: string;
  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}

export class OnDemandPayoutCommandDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationKey!: string;
  @ApiProperty({
    format: 'date-time',
    description:
      'Start of the settled period (inclusive), ISO 8601 with timezone',
  })
  @IsDateString({ strict: true })
  periodFrom!: string;
  @ApiProperty({
    format: 'date-time',
    description:
      'End of the settled period (exclusive), not in the future; ledger entries posted before it are captured',
  })
  @IsDateString({ strict: true })
  periodTo!: string;
}
export class PayoutCommandDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationKey!: string;
  @ApiProperty({
    minimum: 1,
    description:
      'Current statement revision. A newly opened dispute also advances this revision; reload after a version conflict.',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version!: number;
}
export class PayoutDisputeCommandDto extends PayoutCommandDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(1000) reason!: string;
}
export class PayoutResolveCommandDto extends PayoutCommandDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(1000) reason!: string;
  @ApiProperty({ example: '0' })
  @Matches(/^-?(0|[1-9]\d{0,19})$/)
  adjustmentVnd!: string;
}
export class PayoutTransferCommandDto extends PayoutCommandDto {
  @ApiProperty() @Matches(/^[1-9]\d{0,19}$/) amountVnd!: string;
  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  bankReference!: string;
  @ApiProperty() @IsString() @MaxLength(500) evidenceKey!: string;
  @ApiProperty({ format: 'date-time' })
  @IsDateString({ strict: true })
  @Matches(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/,
  )
  transferredAt!: string;
}
export class PayoutMutationDto {
  @ApiProperty() statementId!: string;
  @ApiProperty() status!: string;
  @ApiProperty() version!: number;
  @ApiPropertyOptional() disputeId?: string;
  @ApiPropertyOptional() transferId?: string;
}
export class PayoutStatementViewDto {
  @ApiProperty({
    enum: ['WEEKLY', 'ON_DEMAND'],
    description:
      'WEEKLY follows the Monday/Tuesday/Wednesday calendar; ON_DEMAND covers an Accountant-chosen period.',
  })
  cycleKind!: 'WEEKLY' | 'ON_DEMAND';
  @ApiProperty() pendingReconBatchCount!: number;
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty() status!: string;
  @ApiProperty() version!: number;
  @ApiProperty() periodStart!: string;
  @ApiProperty() periodEnd!: string;
  @ApiProperty({ nullable: true, type: String }) cutoffAt!: string | null;
  @ApiProperty() reviewDeadlineAt!: string;
  @ApiProperty() eligibleAmountVnd!: string;
  @ApiProperty() openingBalanceVnd!: string;
  @ApiProperty() closingBalanceVnd!: string;
  @ApiProperty({ nullable: true, type: String }) approvedAmountVnd!:
    | string
    | null;
  @ApiProperty({ nullable: true, type: String }) sentAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) confirmedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) approvedAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) closedAt!: string | null;
  @ApiProperty() isLegacy!: boolean;
}

export class PayoutDisputeViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() reason!: string;
  @ApiProperty() status!: string;
  @ApiProperty() amountVnd!: string;
  @ApiProperty({ nullable: true, type: String }) resolutionReason!:
    | string
    | null;
  @ApiProperty({ nullable: true, type: String }) adjustmentEntryId!:
    | string
    | null;
}
export class PayoutReviewSummaryDto {
  @ApiProperty() openDisputeCount!: number;
  @ApiProperty({
    description:
      'Open disputed credits; exact VND, not deducted twice from frozen eligibility.',
  })
  disputedCreditsVnd!: string;
  @ApiProperty({
    description:
      'Absolute open disputed debits; the posted ledger is unchanged.',
  })
  disputedDebitsVnd!: string;
}
export class PayoutTransferViewDto {
  @ApiProperty() isLate!: boolean;
  @ApiProperty() id!: string;
  @ApiProperty() bankReference!: string;
  @ApiProperty() amountVnd!: string;
  @ApiProperty({ format: 'date-time' }) confirmedAt!: string;
}
export class PayoutStatementDetailDto extends PayoutStatementViewDto {
  @ApiProperty({ type: PayoutReviewSummaryDto })
  review!: PayoutReviewSummaryDto;
  @ApiProperty({ type: PayoutTransferViewDto, nullable: true })
  transfer!: PayoutTransferViewDto | null;
}
export class PayoutLineViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() ledgerEntryId!: string;
  @ApiProperty() amountVnd!: string;
  @ApiProperty() lineStatus!: string;
  @ApiProperty({ nullable: true, type: String }) carryForwardFromLineId!:
    | string
    | null;
  @ApiProperty() entryType!: string;
  @ApiProperty() sourceType!: string;
  @ApiProperty() sourceId!: string;
  @ApiProperty() componentKey!: string;
  /** Billable fee kind (FREIGHT, PICK_PACK_ORDER, ...) so a fee line is not shown as a generic service fee. */
  @ApiProperty({ nullable: true, type: String }) feeType!: string | null;
  @ApiProperty() postedAt!: string;
  @ApiProperty({ type: [PayoutDisputeViewDto] })
  disputes!: PayoutDisputeViewDto[];
}

/** Accountant seller picker row: only the fields needed to identify a seller. */
export interface SellerDirectoryItemDto {
  id: string;
  name: string;
  slug: string;
}
