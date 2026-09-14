import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { CursorPaginationQueryDto, i18nMessage } from '@smartchain/shared';
import {
  WAREHOUSE_STATUSES,
  type WarehouseStatus,
} from '../domain/warehouse.types';

export class CreateWarehouseDto {
  @ApiProperty({ maxLength: 50, pattern: '^[A-Z0-9_-]+$' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(50, { message: i18nMessage('validation.maxLength', { max: 50 }) })
  @Matches(/^[A-Z0-9_-]+$/, { message: i18nMessage('validation.pattern') })
  code!: string;

  @ApiProperty({ minLength: 2, maxLength: 200 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(200, {
    message: i18nMessage('validation.maxLength', { max: 200 }),
  })
  name!: string;

  @ApiProperty({ minLength: 5, maxLength: 500 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(500, {
    message: i18nMessage('validation.maxLength', { max: 500 }),
  })
  address!: string;

  @ApiProperty({ maxLength: 20 })
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  provinceCode!: string;

  @ApiProperty({ maxLength: 20 })
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  districtCode!: string;

  @ApiProperty({ maxLength: 20 })
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  wardCode!: string;

  @ApiProperty({ minimum: -90, maximum: 90 })
  @IsNumber({}, { message: i18nMessage('validation.number') })
  @Min(-90, { message: i18nMessage('validation.minimum', { min: -90 }) })
  @Max(90, { message: i18nMessage('validation.maximum', { max: 90 }) })
  latitude!: number;

  @ApiProperty({ minimum: -180, maximum: 180 })
  @IsNumber({}, { message: i18nMessage('validation.number') })
  @Min(-180, { message: i18nMessage('validation.minimum', { min: -180 }) })
  @Max(180, { message: i18nMessage('validation.maximum', { max: 180 }) })
  longitude!: number;

  @ApiProperty({ minimum: 1, maximum: 1000000 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(1000000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  dailyCapacity!: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100, default: 0 })
  @IsOptional()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(100, { message: i18nMessage('validation.maximum', { max: 100 }) })
  priority?: number;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(200, {
    message: i18nMessage('validation.maxLength', { max: 200 }),
  })
  contactName?: string;

  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  contactPhone?: string;

  @ApiPropertyOptional({ format: 'email' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @IsEmail({}, { message: i18nMessage('validation.email') })
  contactEmail?: string;
}

export class UpdateWarehouseDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 200 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(200, {
    message: i18nMessage('validation.maxLength', { max: 200 }),
  })
  name?: string;

  @ApiPropertyOptional({ minLength: 5, maxLength: 500 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(500, {
    message: i18nMessage('validation.maxLength', { max: 500 }),
  })
  address?: string;

  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  provinceCode?: string;

  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  districtCode?: string;

  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  wardCode?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 1000000 })
  @IsOptional()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(1000000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  dailyCapacity?: number;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(200, {
    message: i18nMessage('validation.maxLength', { max: 200 }),
  })
  contactName?: string | null;

  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  contactPhone?: string | null;

  @ApiPropertyOptional({ format: 'email' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @IsEmail({}, { message: i18nMessage('validation.email') })
  contactEmail?: string | null;
}

export class SetWarehouseStatusDto {
  @ApiProperty({ enum: WAREHOUSE_STATUSES })
  @IsEnum(WAREHOUSE_STATUSES, { message: i18nMessage('validation.enum') })
  status!: WarehouseStatus;
}

export class WarehouseListQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  override cursor?: string;

  @ApiPropertyOptional({ enum: WAREHOUSE_STATUSES })
  @IsOptional()
  @IsEnum(WAREHOUSE_STATUSES, { message: i18nMessage('validation.enum') })
  status?: WarehouseStatus;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  search?: string;
}
