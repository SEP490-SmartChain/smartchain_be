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
  MinLength,
} from 'class-validator';
import { i18nMessage } from '@smartchain/shared';
import {
  RECEIPT_REVIEW_DECISIONS,
  type ReceiptReviewInput,
} from '../domain/receipt-review';

export class ReceiptReviewDto implements ReceiptReviewInput {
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
  @ApiProperty({ enum: RECEIPT_REVIEW_DECISIONS })
  @IsIn(RECEIPT_REVIEW_DECISIONS, { message: i18nMessage('validation.enum') })
  decision!: ReceiptReviewInput['decision'];
  @ApiProperty({ maxLength: 1000 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(1000, {
    message: i18nMessage('validation.maxLength', { max: 1000 }),
  })
  reason!: string;
  @ApiProperty({ type: [String], maxItems: 5000 })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMaxSize(5000, {
    message: i18nMessage('validation.arrayMaxSize', { max: 5000 }),
  })
  @ArrayUnique({ message: i18nMessage('validation.arrayUnique') })
  @IsUUID('4', { each: true, message: i18nMessage('validation.uuid') })
  inspectionIds!: string[];
  @ApiProperty({ type: [String], maxItems: 5100 })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMaxSize(5100, {
    message: i18nMessage('validation.arrayMaxSize', { max: 5100 }),
  })
  @ArrayUnique({ message: i18nMessage('validation.arrayUnique') })
  @IsUUID('4', { each: true, message: i18nMessage('validation.uuid') })
  discrepancyIds!: string[];
}
