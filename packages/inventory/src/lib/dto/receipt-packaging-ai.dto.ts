import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Equals,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { i18nMessage } from '@orca/shared';

export class ReceiptPackagingRequestDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Stable operation UUID; retry preserves the same payload.',
  })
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
  inboundLineId!: string;
  @ApiProperty({
    format: 'uuid',
    description:
      'Own verified receipt-session image, maximum 4 MiB; no raw URL or object key.',
  })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  evidenceId!: string;
}
export class ReceiptPackagingAcceptDto {
  @ApiProperty({
    enum: [true],
    description: 'Explicit human confirmation against the physical packaging.',
  })
  @Equals(true, { message: i18nMessage('inbound.packagingInvalid') })
  confirmed!: true;
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  lotCode?: string;
  @ApiPropertyOptional({ format: 'date' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: i18nMessage('validation.isoDate'),
  })
  manufacturedOn?: string;
  @ApiPropertyOptional({
    format: 'date',
    description:
      'User-confirmed date only. Raw ambiguous OCR text is never interpreted automatically.',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: i18nMessage('validation.isoDate'),
  })
  expiresOn?: string;
}
