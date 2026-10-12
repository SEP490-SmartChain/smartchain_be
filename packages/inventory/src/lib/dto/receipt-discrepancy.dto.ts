import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  ValidateIf,
  MinLength,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { i18nMessage } from '@smartchain/shared';
import {
  DISCREPANCY_TYPES,
  type ReceiptDiscrepancyInput,
} from '../domain/receipt-discrepancy';
export class ReceiptDiscrepancyDto implements ReceiptDiscrepancyInput {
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
  inboundLineId!: string;
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Required only for quality discrepancies; quantity discrepancy uses the full ASN line count.',
  })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  receivingRecordId?: string;
  @ApiProperty({ enum: DISCREPANCY_TYPES })
  @IsIn(DISCREPANCY_TYPES, { message: i18nMessage('validation.enum') })
  discrepancyType!: ReceiptDiscrepancyInput['discrepancyType'];
  @ApiProperty({ maxLength: 1000 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(1000, {
    message: i18nMessage('validation.maxLength', { max: 1000 }),
  })
  reason!: string;
}
