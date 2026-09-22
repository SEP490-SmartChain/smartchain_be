import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { i18nMessage } from '@smartchain/shared';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** SRS Report 3 §3.9.1: cân nặng thực tối đa 100 kg, lưu bằng gram. */
export const PRODUCT_MAX_WEIGHT_G = 100_000;
/** SRS Report 3 §3.9.1: mỗi cạnh tối đa 200 cm. */
export const PRODUCT_MAX_DIMENSION_CM = 200;
/** Giới hạn phần nguyên của cột `declared_value` DECIMAL(14, 2). */
export const PRODUCT_MAX_DECLARED_VALUE = 999_999_999_999;

const DIMENSION_DECIMAL_PLACES = 2;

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
      { message: i18nMessage('validation.number') },
    ),
    IsPositive({ message: i18nMessage('validation.positive') }),
    Max(PRODUCT_MAX_DIMENSION_CM, {
      message: i18nMessage('validation.maximum', {
        max: PRODUCT_MAX_DIMENSION_CM,
      }),
    }),
  );
}

export class UpdateProductDto {
  @ApiProperty({ description: 'Product description', maxLength: 255 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @MaxLength(255, {
    message: i18nMessage('validation.maxLength', { max: 255 }),
  })
  name!: string;

  @ApiProperty({
    description: 'Actual weight in grams',
    minimum: 1,
    maximum: PRODUCT_MAX_WEIGHT_G,
    example: 500,
  })
  @IsInt({ message: i18nMessage('validation.integer') })
  @IsPositive({ message: i18nMessage('validation.positive') })
  @Max(PRODUCT_MAX_WEIGHT_G, {
    message: i18nMessage('validation.maximum', { max: PRODUCT_MAX_WEIGHT_G }),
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
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(PRODUCT_MAX_DECLARED_VALUE, {
    message: i18nMessage('validation.maximum', {
      max: PRODUCT_MAX_DECLARED_VALUE,
    }),
  })
  declaredValue!: number;

  @ApiProperty({ description: 'Whether the SKU is available for orders' })
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  isActive!: boolean;

  @ApiProperty({
    description:
      'The `updatedAt` value the client last read; the update is rejected with 409 if the SKU changed since',
    format: 'date-time',
  })
  @IsISO8601(
    { strict: true, strictSeparator: true },
    { message: i18nMessage('validation.isoDate') },
  )
  expectedUpdatedAt!: string;
}
