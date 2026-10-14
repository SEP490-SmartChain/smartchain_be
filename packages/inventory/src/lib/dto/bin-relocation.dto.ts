import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { i18nMessage } from '@smartchain/shared';
import type { BinRelocationInput } from '../domain/bin-relocation';
export class BinRelocationDto implements BinRelocationInput {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  operationKey!: string;
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  toBinId!: string;
  @ApiProperty({ minimum: 1, maximum: 2147483646 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2147483646, {
    message: i18nMessage('validation.maximum', { max: 2147483646 }),
  })
  expectedVersion!: number;
  @ApiProperty({ minimum: 1, maximum: 2147483646 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2147483646, {
    message: i18nMessage('validation.maximum', { max: 2147483646 }),
  })
  qty!: number;
  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  fromBinScan!: string;
  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  toBinScan!: string;
  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  skuScan!: string;
  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  lotScan!: string;
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(3, { message: i18nMessage('validation.minLength', { min: 3 }) })
  @MaxLength(500, {
    message: i18nMessage('validation.maxLength', { max: 500 }),
  })
  reason!: string;
}
export class RelocationBinQueryDto {
  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(64, { message: i18nMessage('validation.maxLength', { max: 64 }) })
  search?: string;
}
