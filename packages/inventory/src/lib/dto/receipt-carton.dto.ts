import { ApiProperty } from '@nestjs/swagger';
import {
  IsInt,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { i18nMessage } from '@orca/shared';

import type { ReceiptCartonInput } from '../domain/receipt-cartons';

export class ReceiptCartonDto implements ReceiptCartonInput {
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

  @ApiProperty({
    minimum: 0,
    maximum: 1000000,
    description:
      'Physically confirmed cartons; never copied from seller declarations or SKU units.',
  })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(1000000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  actualCartonCount!: number;

  @ApiProperty({ minLength: 3, maxLength: 1000 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(3, { message: i18nMessage('validation.minLength', { min: 3 }) })
  @MaxLength(1000, {
    message: i18nMessage('validation.maxLength', { max: 1000 }),
  })
  reason!: string;
}
