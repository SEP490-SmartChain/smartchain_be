import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { i18nMessage } from '@smartchain/shared';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsOptional,
  Matches,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import {
  DIMENSION_DECIMAL_PLACES,
  PRODUCT_MAX_DECLARED_VALUE,
  PRODUCT_MAX_DIMENSION_CM,
  PRODUCT_MAX_WEIGHT_G,
  PRODUCT_NAME_MAX_LENGTH,
} from '../domain/product-limits';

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

  @ApiProperty({
    description: 'Product description',
    maxLength: PRODUCT_NAME_MAX_LENGTH,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @MaxLength(PRODUCT_NAME_MAX_LENGTH, {
    message: i18nMessage('validation.maxLength', {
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

  /**
   * `@IsDate` sau `@Type(() => Date)` loại được cả chuỗi ISO 8601 hợp lệ nhưng
   * `Date` không parse nổi (dạng rút gọn `20260902`, tuần `2026-W37-1`, ngày
   * thứ tự `2026-246`). Nếu chỉ kiểm bằng `@IsISO8601`, các giá trị đó tạo ra
   * Invalid Date và làm Prisma ném lỗi ở tầng repository, trả 500 thay vì 400.
   */
  @ApiProperty({
    description:
      'The `updatedAt` value the client last read; the update is rejected with 409 if the SKU changed since',
    format: 'date-time',
    type: String,
  })
  @Type(() => Date)
  @IsDate({ message: i18nMessage('validation.isoDate') })
  expectedUpdatedAt!: Date;
}
