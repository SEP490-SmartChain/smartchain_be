import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { CursorPaginationQueryDto, i18nMessage } from '@smartchain/shared';

import { ZONE_TYPES, type ZoneType } from '../domain/warehouse-layout.types';

export class LayoutListDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  zoneId?: string;
}
export class CreateZoneDto {
  @ApiProperty({ maxLength: 20, pattern: '^[A-Z0-9_-]+$' })
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  @Matches(/^[A-Z0-9_-]+$/, { message: i18nMessage('validation.pattern') })
  code!: string;
  @ApiProperty({ enum: ZONE_TYPES })
  @IsIn(ZONE_TYPES, { message: i18nMessage('validation.enum') })
  zoneType!: ZoneType;
  @ApiProperty({ default: true })
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  isActive = true;
}
export class UpdateZoneDto extends PickType(CreateZoneDto, [
  'zoneType',
  'isActive',
] as const) {
  @ApiProperty({ type: String, format: 'date-time' })
  @Type(() => Date)
  @IsDate({ message: i18nMessage('validation.isoDate') })
  expectedUpdatedAt!: Date;
}
export class CreateBinDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  zoneId!: string;
  @ApiProperty({ pattern: '^[A-Z0-9_-]+$', maxLength: 100 })
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  @Matches(/^[A-Z0-9_-]+$/, { message: i18nMessage('validation.pattern') })
  code!: string;
  @ApiProperty({
    description: 'Positive integer grams as an exact decimal string',
    example: '100000',
  })
  @Matches(/^[1-9]\d{0,17}$/, { message: i18nMessage('validation.pattern') })
  maxWeightG!: string;
  @ApiProperty({
    description: 'Positive cubic metres, up to six decimal places',
    example: '1.500000',
  })
  @Matches(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/, {
    message: i18nMessage('validation.pattern'),
  })
  maxVolumeM3!: string;
}
export class UpdateBinDto extends PickType(CreateBinDto, [
  'maxWeightG',
  'maxVolumeM3',
] as const) {
  @ApiProperty()
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  isActive!: boolean;
  @ApiProperty({ minimum: 1 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  expectedVersion!: number;
}
export class BulkBinsDto extends PickType(CreateBinDto, [
  'zoneId',
  'maxWeightG',
  'maxVolumeM3',
] as const) {
  @ApiProperty({ minimum: 1, maximum: 99, default: 1 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(99, { message: i18nMessage('validation.maximum', { max: 99 }) })
  aisleStart = 1;
  @ApiProperty({ minimum: 1, maximum: 99, default: 1 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(99, { message: i18nMessage('validation.maximum', { max: 99 }) })
  aisleCount = 1;
  @ApiProperty({ minimum: 1, maximum: 99, default: 1 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(99, { message: i18nMessage('validation.maximum', { max: 99 }) })
  rackStart = 1;
  @ApiProperty({ minimum: 1, maximum: 99, default: 1 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(99, { message: i18nMessage('validation.maximum', { max: 99 }) })
  rackCount = 1;
  @ApiProperty({ minimum: 1, maximum: 99, default: 1 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(99, { message: i18nMessage('validation.maximum', { max: 99 }) })
  levelStart = 1;
  @ApiProperty({ minimum: 1, maximum: 99, default: 1 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(99, { message: i18nMessage('validation.maximum', { max: 99 }) })
  levelCount = 1;
}
