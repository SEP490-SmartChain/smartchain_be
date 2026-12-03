import { i18nMessage } from '@orca/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class ClaimQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Query parameter, not a body field. Required for Ops-scoped actions and must be the selected, currently assigned warehouse. Seller Owner can omit it; Accountant/Admin can omit it for global reads. If supplied, SQL still requires an exact claim-warehouse match.',
  })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  warehouseId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  after?: string;
  @ApiPropertyOptional({
    enum: ['OPEN', 'INVESTIGATING', 'APPROVED', 'REJECTED', 'CREDITED'],
  })
  @IsOptional()
  @IsIn(['OPEN', 'INVESTIGATING', 'APPROVED', 'REJECTED', 'CREDITED'], {
    message: i18nMessage('validation.enum'),
  })
  status?: string;
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  search?: string;
}
export class ClaimEvidenceResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() contentType!: string;
  @ApiProperty() fileSizeBytes!: number;
  @ApiProperty() sha256!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  verifiedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() canConfirm!: boolean;
}
export class ClaimHistoryResponseDto {
  @ApiProperty({ format: 'uuid' }) operationId!: string;
  @ApiProperty({ enum: ['OPEN', 'INVESTIGATE', 'APPROVE', 'REJECT'] })
  kind!: string;
  @ApiProperty({ enum: ['TENANT', 'PLATFORM'] }) actorScope!: string;
  @ApiProperty() note!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}
export class ClaimCommandResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty({
    enum: ['OPEN', 'INVESTIGATING', 'APPROVED', 'REJECTED', 'CREDITED'],
  })
  status!: string;
  @ApiProperty({ type: String, nullable: true }) approvedAmountVnd!:
    | string
    | null;
  @ApiProperty({ enum: ['NOT_APPROVED', 'PENDING', 'POSTED', 'NOT_DUE'] })
  creditState!: string;
}
export class ClaimDetailResponseDto extends ClaimCommandResponseDto {
  @ApiProperty({ format: 'uuid' }) tenantId!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseName!: string;
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  fulfillmentItemId!: string | null;
  @ApiProperty() orderReference!: string;
  @ApiProperty() sequenceNo!: number;
  @ApiProperty({ type: String, nullable: true }) sku!: string | null;
  @ApiProperty({ type: String, nullable: true }) productName!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  returnOrderId!: string | null;
  @ApiProperty({ type: String, nullable: true, enum: ['LOST', 'DAMAGED'] })
  incidentType!: string | null;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['ORCA_WAREHOUSE', 'CARRIER', 'SELLER'],
  })
  responsibility!: string | null;
  @ApiProperty() affectedQty!: number;
  @ApiProperty() declaredCostVnd!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['ORDER_SNAPSHOT', 'SELLER_DECLARED', 'OPS_DECLARED'],
  })
  declaredCostSource!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) contractId!:
    | string
    | null;
  @ApiProperty() contractCapVnd!: string;
  @ApiProperty() maximumCreditVnd!: string;
  @ApiProperty({ type: String, nullable: true }) investigationNote!:
    | string
    | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  investigationCompletedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) decisionNote!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  carrierDisputeId!: string | null;
  @ApiProperty({ type: String, nullable: true }) carrierDisputeStatus!:
    | string
    | null;
  @ApiPropertyOptional() hasConfirmedShipment?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true })
  shipmentTrackingNumber?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  carrierName?: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty() canAddEvidence!: boolean;
  @ApiProperty() canInvestigate!: boolean;
  @ApiProperty() canDecide!: boolean;
  @ApiProperty({ type: () => [ClaimEvidenceResponseDto] })
  evidence!: ClaimEvidenceResponseDto[];
  @ApiProperty({
    type: () => [ClaimHistoryResponseDto],
    description: 'At most 50 most recent immutable workflow operations.',
  })
  history!: ClaimHistoryResponseDto[];
}
export class ClaimSourceResponseDto {
  @ApiProperty({ format: 'uuid' }) fulfillmentItemId!: string;
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty({ format: 'uuid' }) tenantId!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() orderReference!: string;
  @ApiProperty() sequenceNo!: number;
  @ApiProperty({ type: String, nullable: true }) sku!: string | null;
  @ApiProperty({ type: String, nullable: true }) productName!: string | null;
  @ApiProperty() parcelQty!: number;
  @ApiProperty() remainingQty!: number;
  @ApiProperty({ type: String, nullable: true }) declaredCostVnd!:
    | string
    | null;
}
export class ClaimPageResponseDto {
  @ApiProperty({ type: () => [ClaimDetailResponseDto] })
  items!: ClaimDetailResponseDto[];
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) nextCursor!:
    | string
    | null;
}
export class ClaimSourcesPageResponseDto {
  @ApiProperty({ type: () => [ClaimSourceResponseDto] })
  items!: ClaimSourceResponseDto[];
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) nextCursor!:
    | string
    | null;
}
export class ClaimUploadResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['PUT'] }) method!: string;
  @ApiProperty() uploadUrl!: string;
  @ApiProperty() expiresInSeconds!: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  headers!: Record<string, string>;
}
export class ClaimConfirmResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) verifiedAt!: string;
}
export class ClaimDownloadResponseDto {
  @ApiProperty() downloadUrl!: string;
  @ApiProperty() expiresInSeconds!: number;
}
export class ClaimCancelResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() cancelled!: boolean;
}

/** Manager-only allowlisted task projection; intentionally excludes claim detail. */
export class ClaimEvidenceTaskQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  warehouseId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  after?: string;
}

export class ClaimEvidenceTaskItemResponseDto {
  @ApiProperty({ format: 'uuid' }) claimId!: string;
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty() sequenceNo!: number;
  @ApiProperty({ enum: ['LOST', 'DAMAGED'] })
  incidentType!: 'LOST' | 'DAMAGED';
  @ApiProperty({ enum: ['OPEN', 'INVESTIGATING'] })
  status!: 'OPEN' | 'INVESTIGATING';
  @ApiProperty() version!: number;
  @ApiProperty() canSubmitEvidence!: boolean;
}

export class ClaimEvidenceTasksPageResponseDto {
  @ApiProperty({ type: () => [ClaimEvidenceTaskItemResponseDto] })
  items!: ClaimEvidenceTaskItemResponseDto[];
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  nextAfter!: string | null;
}

export class ClaimEvidenceTaskConfirmResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) verifiedAt!: string;
  @ApiProperty() version!: number;
}
