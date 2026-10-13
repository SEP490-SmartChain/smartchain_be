import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { i18nMessage } from '@smartchain/shared';
import {
  QC_REASONS,
  type ReceiptInspectionInput,
} from '../domain/receipt-inspection';
export class ReceiptInspectionDto implements ReceiptInspectionInput {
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
  @ApiProperty({ minimum: 0, maximum: 1000000 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(1000000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  acceptedQty!: number;
  @ApiProperty({ minimum: 0, maximum: 1000000 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(1000000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  quarantinedQty!: number;
  @ApiProperty({ minimum: 0, maximum: 1000000 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(1000000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  rejectedQty!: number;
  @ApiProperty({ enum: QC_REASONS })
  @IsIn(QC_REASONS, { message: i18nMessage('validation.enum') })
  reasonCode!: ReceiptInspectionInput['reasonCode'];
  @ApiProperty({ maxLength: 1000 })
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(1000, {
    message: i18nMessage('validation.maxLength', { max: 1000 }),
  })
  reason!: string;
  @ApiProperty({ type: [String], maxItems: 10 })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMaxSize(10, {
    message: i18nMessage('validation.arrayMaxSize', { max: 10 }),
  })
  @ArrayUnique({ message: i18nMessage('validation.arrayUnique') })
  @IsUUID('4', { each: true, message: i18nMessage('validation.uuid') })
  photoIds!: string[];
}
