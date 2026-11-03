import { ApiProperty, PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsOptional,
  Matches,
  IsString,
  MaxLength,
  IsInt,
  IsNumber,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';

import { i18nMessage } from '@orca/shared';

import { SyncProductItemDto } from './sync-products.dto';

export class CreateProductDto extends SyncProductItemDto {
  @ApiProperty({ required: false, nullable: true, maxLength: 128 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  barcode?: string | null;

  @ApiProperty({
    required: false,
    nullable: true,
    description: 'Exact whole VND declared cost',
    type: String,
    pattern: '^[0-9]{1,20}$',
  })
  @IsOptional()
  @Matches(/^[0-9]{1,20}$/, { message: i18nMessage('validation.pattern') })
  declaredCostVnd?: string | null;

  @ApiProperty({ default: true })
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  trackLot = true;

  @ApiProperty({ default: false })
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  trackExpiry = false;

  @ApiProperty({
    default: false,
    description: 'Require the physical manufacture date at receiving',
  })
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  manufactureRequired = false;

  @ApiProperty({ nullable: true, minimum: 1, maximum: 36500, default: null })
  @ValidateIf((_dto: unknown, value: unknown) => value !== null)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(36500, { message: i18nMessage('validation.maximum', { max: 36500 }) })
  shelfLifeDays: number | null = null;

  @ApiProperty({ minimum: 0, maximum: 100, default: 50 })
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: i18nMessage('validation.number') },
  )
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(100, { message: i18nMessage('validation.maximum', { max: 100 }) })
  minInboundShelfLifePct = 50;

  @ApiProperty({ minimum: 0, maximum: 36500, default: 30 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(36500, { message: i18nMessage('validation.maximum', { max: 36500 }) })
  minOutboundDays = 30;

  @ApiProperty({
    description:
      'Near-expiry warning threshold, separate from outbound eligibility',
    minimum: 0,
    maximum: 36500,
    default: 30,
  })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(36500, { message: i18nMessage('validation.maximum', { max: 36500 }) })
  nearExpiryDays = 30;
}

export class ConfigureProductDto extends PickType(CreateProductDto, [
  'trackLot',
  'trackExpiry',
  'manufactureRequired',
  'shelfLifeDays',
  'minInboundShelfLifePct',
  'minOutboundDays',
  'nearExpiryDays',
] as const) {
  @ApiProperty({ format: 'date-time', type: String })
  @Type(() => Date)
  @IsDate({ message: i18nMessage('validation.isoDate') })
  expectedUpdatedAt!: Date;
}

export class ImportProductsDto {
  @ApiProperty({
    type: [CreateProductDto],
    description: 'Excel rows; each row is validated independently',
    minItems: 1,
    maxItems: 100,
  })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMinSize(1, {
    message: i18nMessage('validation.arrayMinSize', { min: 1 }),
  })
  @ArrayMaxSize(100, {
    message: i18nMessage('validation.arrayMaxSize', { max: 100 }),
  })
  @Allow()
  items!: unknown[];
}
