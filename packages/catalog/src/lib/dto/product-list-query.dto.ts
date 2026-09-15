import { ApiPropertyOptional } from '@nestjs/swagger';
import { CursorPaginationQueryDto, i18nMessage } from '@smartchain/shared';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

function toOptionalBoolean({ value }: { value: unknown }): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

export class ProductListQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Product UUID cursor for keyset pagination',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  override cursor?: string = undefined;

  @ApiPropertyOptional({
    description: 'Search term matching product SKU or name',
    maxLength: 100,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  search?: string;

  @ApiPropertyOptional({ description: 'Filter by active status' })
  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  isActive?: boolean;
}
