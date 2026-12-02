import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  Matches,
} from 'class-validator';
import { i18nMessage } from '@orca/shared';

export class PickEvidenceUploadDto {
  @ApiProperty({ enum: ['image/png', 'image/jpeg', 'image/webp'] })
  @IsIn(['image/png', 'image/jpeg', 'image/webp'], {
    message: i18nMessage('validation.enum'),
  })
  contentType!: string;
  @ApiProperty()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(12, { message: i18nMessage('validation.minimum', { min: 12 }) })
  @Max(5 * 1024 * 1024, {
    message: i18nMessage('validation.maximum', { max: 5 * 1024 * 1024 }),
  })
  fileSizeBytes!: number;
  @ApiProperty()
  @Matches(/^[a-f0-9]{64}$/, { message: i18nMessage('validation.string') })
  sha256!: string;
}
export class PickEvidenceKeyDto {
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(500, {
    message: i18nMessage('validation.maxLength', { max: 500 }),
  })
  evidenceKey!: string;
}

export class PickWaveDto {
  @ApiProperty()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  clientScanId!: string;
  @ApiProperty()
  @IsDateString({}, { message: i18nMessage('validation.isoDate') })
  cutoffAt!: string;
  @ApiProperty()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  assigneeId!: string;
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 50,
    default: 50,
    description:
      'Requested cart parcel slots; server hard-clamps at 50 and 500 pick lines',
  })
  @IsOptional()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(50, { message: i18nMessage('validation.maximum', { max: 50 }) })
  maxParcels?: number;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  sellerId?: string;
}
export class PickWavePreviewDto {
  @ApiProperty()
  @IsDateString({}, { message: i18nMessage('validation.isoDate') })
  cutoffAt!: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 50 })
  @IsOptional()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(50, { message: i18nMessage('validation.maximum', { max: 50 }) })
  maxParcels?: number;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  sellerId?: string;
}
export class PickScanDto {
  @ApiProperty()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  clientScanId!: string;
  @ApiProperty()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  expectedVersion!: number;
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  binScan!: string;
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  skuScan!: string;
  @ApiPropertyOptional({
    description:
      'Omit only when the SKU is not expiry-tracked and the bin holds a single lot of it.',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  lotScan?: string;
  @ApiProperty()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(1000000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  qty!: number;
}
export class PickShortDto {
  @ApiProperty()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  clientScanId!: string;
  @ApiProperty()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  expectedVersion!: number;
  @ApiProperty()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(1000000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  observedQty!: number;
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(1000, {
    message: i18nMessage('validation.maxLength', { max: 1000 }),
  })
  reason!: string;
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(500, {
    message: i18nMessage('validation.maxLength', { max: 500 }),
  })
  evidenceKey!: string;
}
export class PickReplacementDto {
  @ApiProperty()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  clientScanId!: string;
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(1000, {
    message: i18nMessage('validation.maxLength', { max: 1000 }),
  })
  reason!: string;
}
export class PickQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  warehouseId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  cursor?: string;
}
