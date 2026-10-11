import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

/** Optimistic-concurrency token for ASN submit/cancel commands. */
export class AsnVersionDto {
  @ApiProperty({ minimum: 1, maximum: 2147483647 })
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2_147_483_647, {
    message: i18nMessage('validation.maximum', { max: 2147483647 }),
  })
  version!: number;
}

export class CancelAsnDto extends AsnVersionDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(500, {
    message: i18nMessage('validation.maxLength', { max: 500 }),
  })
  reason!: string;
}
