import { ApiPropertyOptional } from '@nestjs/swagger';
import { SellerServiceStatus, TenantStatus } from '@prisma/client';
import { CursorPaginationQueryDto, i18nMessage } from '@orca/shared';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class TenantListQueryDto extends CursorPaginationQueryDto {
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
    description: 'Tenant UUID cursor for keyset pagination',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  override cursor?: string = undefined;

  @ApiPropertyOptional({
    description:
      'Search term matching company name, slug or registered admin email (min 2 characters)',
    example: 'acme',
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
    description: 'Filter by tenant status',
    enum: TenantStatus,
  })
  @IsOptional()
  @IsEnum(TenantStatus)
  status?: TenantStatus;

  @ApiPropertyOptional({ enum: SellerServiceStatus })
  @IsOptional()
  @IsEnum(SellerServiceStatus)
  serviceStatus?: SellerServiceStatus;

  @ApiPropertyOptional({
    description: 'Filter registered on or after this ISO date',
    example: '2026-01-01T00:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601({}, { message: i18nMessage('validation.isoDate') })
  registeredFrom?: string;

  @ApiPropertyOptional({
    description: 'Filter registered on or before this ISO date',
    example: '2026-12-31T23:59:59.999Z',
  })
  @IsOptional()
  @IsISO8601({}, { message: i18nMessage('validation.isoDate') })
  registeredTo?: string;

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
