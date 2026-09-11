import { ApiPropertyOptional } from '@nestjs/swagger';
import { TenantStatus } from '@prisma/client';
import { CursorPaginationQueryDto, i18nMessage } from '@smartchain/shared';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class TenantListQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Tenant UUID cursor for keyset pagination',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  override cursor?: string = undefined;
  @ApiPropertyOptional({
    description: 'Search term matching name, slug, phone or tax ID',
    example: 'acme',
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

  @ApiPropertyOptional({
    description: 'Filter by tenant status',
    enum: TenantStatus,
  })
  @IsOptional()
  @IsEnum(TenantStatus)
  status?: TenantStatus;

  @ApiPropertyOptional({
    description: 'Field to sort by',
    enum: ['createdAt', 'name', 'status'],
    default: 'createdAt',
  })
  @IsOptional()
  @IsIn(['createdAt', 'name', 'status'])
  sortBy: 'createdAt' | 'name' | 'status' = 'createdAt';

  @ApiPropertyOptional({
    description: 'Sort direction',
    enum: ['asc', 'desc'],
    default: 'desc',
  })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder: 'asc' | 'desc' = 'desc';
}
