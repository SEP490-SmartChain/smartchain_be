import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsISO8601,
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

import { i18nMessage } from '@smartchain/shared';

export class CountLotDto {
  @ApiProperty({ maxLength: 100 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  lotCode!: string;

  @ApiProperty({ minimum: 1, maximum: 1000000 })
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(1_000_000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  receivedQty!: number;

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @IsISO8601({ strict: true }, { message: i18nMessage('validation.isoDate') })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: i18nMessage('validation.isoDate'),
  })
  manufacturedOn?: string;

  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @IsISO8601({ strict: true }, { message: i18nMessage('validation.isoDate') })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: i18nMessage('validation.isoDate'),
  })
  expiresOn?: string;
}

export class ReceiptCountDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  operationKey!: string;

  @ApiProperty({ minimum: 1, maximum: 2147483646 })
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2_147_483_646, {
    message: i18nMessage('validation.maximum', { max: 2147483646 }),
  })
  expectedVersion!: number;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  inboundLineId!: string;

  @ApiProperty({ minimum: 0, maximum: 1000000 })
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(1_000_000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  receivedQty!: number;

  @ApiProperty({
    type: [CountLotDto],
    maxItems: 50,
    description: 'Observed lot breakdown; empty only when receivedQty is zero.',
  })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMaxSize(50, {
    message: i18nMessage('validation.arrayMaxSize', { max: 50 }),
  })
  @Type(() => CountLotDto)
  @ValidateNested({ each: true })
  lots!: CountLotDto[];
}
