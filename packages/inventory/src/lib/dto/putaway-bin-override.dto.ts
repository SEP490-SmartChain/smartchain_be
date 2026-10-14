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

import type { PutawayBinOverrideInput } from '../domain/putaway-bin-override';

export class PutawayBinOverrideDto implements PutawayBinOverrideInput {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  operationKey!: string;

  @ApiProperty({ minimum: 1, maximum: 2147483646 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2147483646, {
    message: i18nMessage('validation.maximum', { max: 2147483646 }),
  })
  expectedVersion!: number;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  toBinId!: string;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(3, { message: i18nMessage('validation.minLength', { min: 3 }) })
  @MaxLength(500, {
    message: i18nMessage('validation.maxLength', { max: 500 }),
  })
  reason!: string;
}

export class PutawayBinOptionsQueryDto {
  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(64, { message: i18nMessage('validation.maxLength', { max: 64 }) })
  search?: string;
}
