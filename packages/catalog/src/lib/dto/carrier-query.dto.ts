import { ApiPropertyOptional } from '@nestjs/swagger';
import { CursorPaginationQueryDto, i18nMessage } from '@smartchain/shared';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CarrierListQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Number of items to return (1-50)',
    default: 20,
    minimum: 1,
    maximum: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(50, { message: i18nMessage('validation.maximum', { max: 50 }) })
  override limit = 20;

  @ApiPropertyOptional({
    description: 'Carrier UUID cursor for keyset pagination',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  override cursor?: string = undefined;

  @ApiPropertyOptional({
    description: 'Search term matching carrier code or name (min 2 characters)',
    example: 'ghn',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(2, {
    message: i18nMessage('validation.minLength', { min: 2 }),
  })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  search?: string;

  @ApiPropertyOptional({
    description: 'Filter by active status',
    example: true,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  isActive?: boolean;
}
