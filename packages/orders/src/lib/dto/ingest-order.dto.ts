import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
  ValidateIf,
} from 'class-validator';

import { i18nMessage } from '@orca/shared';

import type { OrderIntakeInput } from '../domain/order-intake.types';

// Existing Order money columns are Decimal(14,2); reject overflow and fractional VND.
const VND_PATTERN = /^(0|[1-9][0-9]{0,11})$/;
function Vnd(required = true): PropertyDecorator {
  return (target, key) => {
    ApiProperty({
      type: String,
      required,
      pattern: VND_PATTERN.source,
      example: '100000',
      description: 'Nonnegative integer VND as a decimal string',
    })(target, key);
    Matches(VND_PATTERN, { message: i18nMessage('validation.pattern') })(
      target,
      key,
    );
  };
}
function Text(min: number, max: number): PropertyDecorator {
  return (target, key) => {
    ApiProperty({ minLength: min, maxLength: max })(target, key);
    IsString({ message: i18nMessage('validation.string') })(target, key);
    Length(min, max, {
      message: i18nMessage('validation.lengthBetween', { min, max }),
    })(target, key);
    Matches(/\S/, { message: i18nMessage('validation.pattern') })(target, key);
  };
}
export class OrderPaymentBreakdownDto {
  @Vnd() discountAmount!: string;
  @Vnd() goodsPaidAmount!: string;
  @Vnd() shippingChargeAmount!: string;
  @Vnd() shippingPaidAmount!: string;
}
export class IngestOrderItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  productId!: string;
  @ApiProperty({ minimum: 1, maximum: 1000000 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(1000000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  qty!: number;
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Vnd(false)
  unitPrice!: string;
}
export class IngestOrderDto implements OrderIntakeInput {
  @ApiPropertyOptional({
    description:
      'Direct total VND to collect from the recipient, including any buyer shipping. Explicit 0 means no collection. Do not combine with legacy payment fields or item sale prices.',
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Vnd(false)
  collectionAmount?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Text(0, 500)
  deliveryNote?: string;
  @ApiPropertyOptional({
    enum: ['ECONOMY', 'BALANCED', 'EXPRESS'],
    default: 'ECONOMY',
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(['ECONOMY', 'BALANCED', 'EXPRESS'], {
    message: i18nMessage('validation.enum'),
  })
  deliveryTier?: 'ECONOMY' | 'BALANCED' | 'EXPRESS';
  @ApiPropertyOptional({
    type: OrderPaymentBreakdownDto,
    description:
      'Optional detailed seller payment declaration. Legacy COD and customerShippingFee must match its outstanding amounts. Omit when using collectionAmount.',
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsObject({ message: i18nMessage('validation.object') })
  @ValidateNested()
  @Type(() => OrderPaymentBreakdownDto)
  paymentBreakdown?: OrderPaymentBreakdownDto;
  @Text(1, 100) externalOrderCode!: string;
  @Text(1, 100) sourceChannel!: string;
  @Text(1, 150) recipientName!: string;
  @ApiProperty({ pattern: '^0[0-9]{9}$', example: '0900000000' })
  @Matches(/^0[0-9]{9}$/, { message: i18nMessage('validation.pattern') })
  recipientPhone!: string;
  @Text(1, 500) recipientAddress!: string;
  @Text(1, 20) toProvinceCode!: string;
  @Text(1, 20) toWardCode!: string;
  @ValidateIf(
    (object: IngestOrderDto, value: unknown) =>
      object.collectionAmount === undefined || value !== undefined,
  )
  @Vnd(false)
  codAmount!: string;
  @ValidateIf(
    (object: IngestOrderDto, value: unknown) =>
      object.collectionAmount === undefined || value !== undefined,
  )
  @Vnd(false)
  declaredValue!: string;
  @ValidateIf(
    (object: IngestOrderDto, value: unknown) =>
      object.collectionAmount === undefined || value !== undefined,
  )
  @Vnd(false)
  customerShippingFee!: string;
  @ApiPropertyOptional({
    enum: ['SENDER', 'RECIPIENT'],
    description:
      'Legacy buyer-freight policy only. Omit for direct collection.',
  })
  @ValidateIf(
    (object: IngestOrderDto, value: unknown) =>
      object.collectionAmount === undefined || value !== undefined,
  )
  @IsIn(['SENDER', 'RECIPIENT'], { message: i18nMessage('validation.enum') })
  shippingFeePayer!: 'SENDER' | 'RECIPIENT';
  @ApiProperty({ type: [IngestOrderItemDto], minItems: 1, maxItems: 100 })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMinSize(1, {
    message: i18nMessage('validation.arrayMinSize', { min: 1 }),
  })
  @ArrayMaxSize(100, {
    message: i18nMessage('validation.arrayMaxSize', { max: 100 }),
  })
  @ArrayUnique(
    (item: unknown) =>
      item !== null && typeof item === 'object'
        ? (item as Record<string, unknown>)['productId']
        : item,
    {
      message: i18nMessage('validation.arrayUnique'),
    },
  )
  @ValidateNested({ each: true })
  @Type(() => IngestOrderItemDto)
  items!: IngestOrderItemDto[];
}
