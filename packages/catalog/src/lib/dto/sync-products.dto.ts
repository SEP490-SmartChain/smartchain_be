import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { i18nFieldMessage } from '@smartchain/shared';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import {
  DANGEROUS_GOODS_CODE_MAX_LENGTH,
  DIMENSION_DECIMAL_PLACES,
  PRODUCT_MAX_DECLARED_VALUE,
  PRODUCT_MAX_DIMENSION_CM,
  PRODUCT_MAX_WEIGHT_G,
  PRODUCT_NAME_MAX_LENGTH,
  PRODUCT_SKU_MAX_LENGTH,
  PRODUCT_SYNC_MAX_ITEMS,
} from '../domain/product-limits';
import type { ProductSyncItem } from '../domain/product.types';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

function DimensionCm(description: string): PropertyDecorator {
  return applyDecorators(
    ApiProperty({
      description,
      exclusiveMinimum: true,
      minimum: 0,
      maximum: PRODUCT_MAX_DIMENSION_CM,
      example: 10.5,
    }),
    IsNumber(
      { maxDecimalPlaces: DIMENSION_DECIMAL_PLACES },
      { message: i18nFieldMessage('validation.number') },
    ),
    IsPositive({ message: i18nFieldMessage('validation.positive') }),
    Max(PRODUCT_MAX_DIMENSION_CM, {
      message: i18nFieldMessage('validation.maximum', {
        max: PRODUCT_MAX_DIMENSION_CM,
      }),
    }),
  );
}

/**
 * Thuộc tính tuỳ chọn: bỏ trống thì giữ giá trị đang lưu. `null` bị từ chối
 * thay vì coi như "không gửi", để ERP không nhầm là đã xoá cờ.
 */
function OptionalFlag(description: string): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({ description, type: Boolean }),
    ValidateIf((_item: unknown, value: unknown) => value !== undefined),
    IsBoolean({ message: i18nFieldMessage('validation.boolean') }),
  );
}

export class SyncProductItemDto implements ProductSyncItem {
  @ApiProperty({
    description:
      'SKU code, unique within the workspace and matched exactly (case-sensitive, no whitespace)',
    maxLength: PRODUCT_SKU_MAX_LENGTH,
    example: 'SKU-ELEC-001',
  })
  @Transform(trimString)
  @IsString({ message: i18nFieldMessage('validation.string') })
  @IsNotEmpty({ message: i18nFieldMessage('validation.notEmpty') })
  @MaxLength(PRODUCT_SKU_MAX_LENGTH, {
    message: i18nFieldMessage('validation.maxLength', {
      max: PRODUCT_SKU_MAX_LENGTH,
    }),
  })
  @Matches(/^\S+$/, { message: i18nFieldMessage('validation.pattern') })
  sku!: string;

  @ApiProperty({
    description: 'Product description',
    maxLength: PRODUCT_NAME_MAX_LENGTH,
  })
  @Transform(trimString)
  @IsString({ message: i18nFieldMessage('validation.string') })
  @IsNotEmpty({ message: i18nFieldMessage('validation.notEmpty') })
  @MaxLength(PRODUCT_NAME_MAX_LENGTH, {
    message: i18nFieldMessage('validation.maxLength', {
      max: PRODUCT_NAME_MAX_LENGTH,
    }),
  })
  name!: string;

  @ApiProperty({
    description: 'Actual weight in grams',
    minimum: 1,
    maximum: PRODUCT_MAX_WEIGHT_G,
    example: 500,
  })
  @IsInt({ message: i18nFieldMessage('validation.integer') })
  @IsPositive({ message: i18nFieldMessage('validation.positive') })
  @Max(PRODUCT_MAX_WEIGHT_G, {
    message: i18nFieldMessage('validation.maximum', {
      max: PRODUCT_MAX_WEIGHT_G,
    }),
  })
  weightG!: number;

  @DimensionCm('Package length in centimetres (max 2 decimal places)')
  lengthCm!: number;

  @DimensionCm('Package width in centimetres (max 2 decimal places)')
  widthCm!: number;

  @DimensionCm('Package height in centimetres (max 2 decimal places)')
  heightCm!: number;

  @ApiProperty({
    description: 'Declared insurance value in VND',
    minimum: 0,
    maximum: PRODUCT_MAX_DECLARED_VALUE,
    example: 120000,
  })
  @IsInt({ message: i18nFieldMessage('validation.integer') })
  @Min(0, { message: i18nFieldMessage('validation.minimum', { min: 0 }) })
  @Max(PRODUCT_MAX_DECLARED_VALUE, {
    message: i18nFieldMessage('validation.maximum', {
      max: PRODUCT_MAX_DECLARED_VALUE,
    }),
  })
  declaredValue!: number;

  @OptionalFlag(
    'Whether the SKU is available for orders; omit to keep the current status (new SKUs default to true)',
  )
  isActive?: boolean;

  @OptionalFlag('Fragile goods; omit to keep the current value')
  isFragile?: boolean;

  @OptionalFlag('Contains liquid; omit to keep the current value')
  containsLiquid?: boolean;

  @OptionalFlag('Contains a battery; omit to keep the current value')
  containsBattery?: boolean;

  @OptionalFlag('Magnetic goods; omit to keep the current value')
  isMagnetic?: boolean;

  @OptionalFlag('Dangerous goods; omit to keep the current value')
  isDangerousGoods?: boolean;

  @ApiPropertyOptional({
    description:
      'Dangerous goods classification code; null clears it, omit to keep the current value',
    type: String,
    nullable: true,
    maxLength: DANGEROUS_GOODS_CODE_MAX_LENGTH,
    example: 'UN3481',
  })
  @Transform(trimString)
  @ValidateIf(
    (_item: unknown, value: unknown) => value !== undefined && value !== null,
  )
  @IsString({ message: i18nFieldMessage('validation.string') })
  @IsNotEmpty({ message: i18nFieldMessage('validation.notEmpty') })
  @MaxLength(DANGEROUS_GOODS_CODE_MAX_LENGTH, {
    message: i18nFieldMessage('validation.maxLength', {
      max: DANGEROUS_GOODS_CODE_MAX_LENGTH,
    }),
  })
  dangerousGoodsCode?: string | null;
}

function skuOf(item: unknown): unknown {
  return typeof item === 'object' && item !== null && 'sku' in item
    ? item.sku
    : item;
}

/**
 * FE-23 Sync SKU Catalog. Một SKU sai làm từ chối cả lô (400) và không ghi gì,
 * nên hai dòng trùng mã SKU cũng bị từ chối thay vì âm thầm chọn một bản.
 */
export class SyncProductsDto {
  @ApiProperty({
    type: [SyncProductItemDto],
    minItems: 1,
    maxItems: PRODUCT_SYNC_MAX_ITEMS,
    description: `SKUs to create or update, 1–${PRODUCT_SYNC_MAX_ITEMS} per request with unique codes`,
  })
  @IsArray({ message: i18nFieldMessage('validation.array') })
  @ArrayMinSize(1, {
    message: i18nFieldMessage('validation.arrayMinSize', { min: 1 }),
  })
  @ArrayMaxSize(PRODUCT_SYNC_MAX_ITEMS, {
    message: i18nFieldMessage('validation.arrayMaxSize', {
      max: PRODUCT_SYNC_MAX_ITEMS,
    }),
  })
  @ArrayUnique(skuOf, { message: i18nFieldMessage('validation.arrayUnique') })
  @ValidateNested({
    each: true,
    message: i18nFieldMessage('validation.object'),
  })
  @Type(() => SyncProductItemDto)
  items!: SyncProductItemDto[];
}
