import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class WorkflowCommandDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationId!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
}
export class WorkflowEvidenceDto {
  @ApiProperty({ enum: ['image/png', 'image/jpeg', 'image/webp'] })
  @IsIn(['image/png', 'image/jpeg', 'image/webp'])
  contentType!: 'image/png' | 'image/jpeg' | 'image/webp';
  @ApiProperty({ maximum: 5242880 })
  @IsInt()
  @Min(12)
  @Max(5242880)
  fileSizeBytes!: number;
  @ApiProperty() @Matches(/^[a-f0-9]{64}$/) sha256!: string;
}
export class WorkflowReviewDto extends WorkflowCommandDto {
  @ApiProperty({ enum: ['APPROVE', 'REJECT'] })
  @IsIn(['APPROVE', 'REJECT'])
  decision!: 'APPROVE' | 'REJECT';
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
}
export class CountPlanDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationId!: string;
  @ApiPropertyOptional({ type: [String], maxItems: 50 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  binIds?: string[];
  @ApiPropertyOptional({ type: [String], maxItems: 100 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  skuCodes?: string[];
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  countWindowStart?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  countWindowEnd?: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') assigneeId!: string;
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
}
export class CountAssignmentDto extends WorkflowCommandDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') assigneeId!: string;
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
}
export class CountObservationDto extends WorkflowCommandDto {
  @ApiProperty() @IsUUID('4') lineId!: string;
  @ApiProperty({
    description: 'Scanned bin code; verified against the snapshotted line.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  binScan!: string;
  @ApiProperty({
    description: 'Scanned SKU; verified against the snapshotted line.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  skuScan!: string;
  @ApiProperty({
    description: 'Scanned lot code; empty only for a non-lot position.',
  })
  @IsString()
  @MaxLength(160)
  lotScan!: string;
  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(1000000)
  observedQty!: number;
  @ApiProperty({ type: WorkflowEvidenceDto })
  @ValidateNested()
  @Type(() => WorkflowEvidenceDto)
  evidence!: WorkflowEvidenceDto;
}
export class DispositionRequestDto {
  @ApiProperty() @IsUUID('4') operationId!: string;
  @ApiProperty() @IsUUID('4') stockId!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1000000) qty!: number;
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
  @ApiProperty({ enum: ['CONSENT', 'POLICY'] })
  @IsIn(['CONSENT', 'POLICY'])
  authorizationMode!: 'CONSENT' | 'POLICY';
  @ApiPropertyOptional({ enum: ['EXPIRED', 'RECALLED'] })
  @IsOptional()
  @IsIn(['EXPIRED', 'RECALLED'])
  policyExceptionCode?: 'EXPIRED' | 'RECALLED';
  @ApiPropertyOptional() @IsOptional() @IsDateString() policyExpiresAt?: string;
}
export class DispositionConfirmDto extends WorkflowCommandDto {
  @ApiProperty() @IsString() @MaxLength(160) binScan!: string;
  @ApiProperty() @IsString() @MaxLength(160) skuScan!: string;
  @ApiProperty() @IsString() @MaxLength(160) lotScan!: string;
  @ApiProperty({ type: WorkflowEvidenceDto })
  @ValidateNested()
  @Type(() => WorkflowEvidenceDto)
  evidence!: WorkflowEvidenceDto;
}
export class PutbackRequestDto {
  @ApiProperty() @IsUUID('4') operationId!: string;
  @ApiProperty() @IsUUID('4') pickConfirmationId!: string;
  @ApiProperty() @IsUUID('4') toBinId!: string;
  @ApiProperty() @IsUUID('4') assigneeId!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1000000) qty!: number;
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
}
export class PutbackConfirmDto extends WorkflowCommandDto {
  @ApiProperty() @IsString() @MaxLength(160) binScan!: string;
  @ApiProperty() @IsString() @MaxLength(160) skuScan!: string;
  @ApiProperty() @IsString() @MaxLength(160) lotScan!: string;
}
export class WorkflowListQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID('4') warehouseId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID('4') cursor?: string;
}

export class PutbackRetargetDto extends WorkflowCommandDto {
  @ApiProperty() @IsUUID('4') toBinId!: string;
  @ApiProperty() @IsUUID('4') assigneeId!: string;
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
}
