import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDate,
  IsInt,
  IsISO8601,
  Matches,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

export class CreateAsnLineDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  productId!: string;

  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(1_000_000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  declaredQty!: number;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  declaredLotCode?: string;

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @IsISO8601({ strict: true }, { message: i18nMessage('validation.isoDate') })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: i18nMessage('validation.isoDate'),
  })
  declaredExpiryOn?: string;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2147483647, {
    message: i18nMessage('validation.maximum', { max: 2147483647 }),
  })
  lineNo?: number;
}

export class CreateAsnDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Reuse this operation key when retrying the same draft creation.',
  })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  operationKey!: string;
  @ApiProperty({ minimum: 1, maximum: 1000 })
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(1000, { message: i18nMessage('validation.maximum', { max: 1000 }) })
  cartonCount!: number;
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  warehouseId!: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  externalReference?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate({ message: i18nMessage('validation.isoDate') })
  expectedArrivalAt?: Date;

  @ApiProperty({ type: [CreateAsnLineDto], minItems: 1, maxItems: 100 })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMinSize(1, {
    message: i18nMessage('validation.arrayMinSize', { min: 1 }),
  })
  @ArrayMaxSize(100, {
    message: i18nMessage('validation.arrayMaxSize', { max: 100 }),
  })
  @ValidateNested({ each: true })
  @Type(() => CreateAsnLineDto)
  lines!: CreateAsnLineDto[];
}
