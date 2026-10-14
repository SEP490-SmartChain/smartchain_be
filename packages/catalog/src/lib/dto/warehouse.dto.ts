import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type, Transform } from 'class-transformer';
import {
  ValidateIf,
  IsDate,
  IsIn,
  IsEmail,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { CursorPaginationQueryDto, i18nMessage } from '@smartchain/shared';
import {
  WAREHOUSE_STATUSES,
  type WarehouseStatus,
} from '../domain/warehouse.types';

export class CreateWarehouseDto {
  @ApiProperty({ enum: ['NORTH', 'CENTRAL', 'SOUTH'] })
  @IsIn(['NORTH', 'CENTRAL', 'SOUTH'])
  region!: 'NORTH' | 'CENTRAL' | 'SOUTH';

  @ApiPropertyOptional({ enum: ['Asia/Ho_Chi_Minh'] })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsIn(['Asia/Ho_Chi_Minh'])
  timeZone?: string;
  @ApiPropertyOptional({ minimum: 0, maximum: 1439 })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(1439)
  cutoffMinute?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 1439 })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(1439)
  operatingStartMinute?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 1440 })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(1440)
  operatingEndMinute?: number;

  @ApiProperty({ maxLength: 50, pattern: '^[A-Z0-9_-]+$' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(50, { message: i18nMessage('validation.maxLength', { max: 50 }) })
  @Matches(/^[A-Z0-9_-]+$/, { message: i18nMessage('validation.pattern') })
  code!: string;

  /** SRS Report 3 p.71: 3–150 ký tự */
  @ApiProperty({ minLength: 3, maxLength: 150 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim()
        : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @Length(3, 150, {
    message: i18nMessage('validation.length', { min: 3, max: 150 }),
  })
  name!: string;

  /** SRS Report 3 p.71: 5–255 ký tự */
  @ApiProperty({ minLength: 5, maxLength: 255 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim()
        : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @Length(5, 255, {
    message: i18nMessage('validation.length', { min: 5, max: 255 }),
  })
  address!: string;

  @ApiProperty({ maxLength: 20 })
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  provinceCode!: string;

  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  districtCode?: string | null;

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
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim()
        : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(200, {
    message: i18nMessage('validation.maxLength', { max: 200 }),
  })
  contactName?: string | null;

  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim()
        : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  contactPhone?: string | null;

  @ApiPropertyOptional({ format: 'email' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim().toLowerCase()
        : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @IsEmail({}, { message: i18nMessage('validation.email') })
  contactEmail?: string | null;
}

export class UpdateWarehouseDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiPropertyOptional({ enum: ['Asia/Ho_Chi_Minh'] })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsIn(['Asia/Ho_Chi_Minh'])
  timeZone?: string;
  @ApiPropertyOptional({ minimum: 0, maximum: 1439 })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(1439)
  cutoffMinute?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 1439 })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(1439)
  operatingStartMinute?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 1440 })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(1440)
  operatingEndMinute?: number;

  /** SRS Report 3 p.71: 3–150 ký tự */
  @ApiPropertyOptional({ minLength: 3, maxLength: 150 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim()
        : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @Length(3, 150, {
    message: i18nMessage('validation.length', { min: 3, max: 150 }),
  })
  name?: string;

  /** SRS Report 3 p.71: 5–255 ký tự */
  @ApiPropertyOptional({ minLength: 5, maxLength: 255 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim()
        : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @Length(5, 255, {
    message: i18nMessage('validation.length', { min: 5, max: 255 }),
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
  districtCode?: string | null;

  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  wardCode?: string;

  /**
   *  Cho phép cập nhật tọa độ GPS cùng địa chỉ.
   * SRS Report 3 p.70-71: tọa độ dùng cho Haversine routing.
   */
  @ApiPropertyOptional({ minimum: -90, maximum: 90 })
  @IsOptional()
  @IsNumber({}, { message: i18nMessage('validation.number') })
  @Min(-90, { message: i18nMessage('validation.minimum', { min: -90 }) })
  @Max(90, { message: i18nMessage('validation.maximum', { max: 90 }) })
  latitude?: number;

  @ApiPropertyOptional({ minimum: -180, maximum: 180 })
  @IsOptional()
  @IsNumber({}, { message: i18nMessage('validation.number') })
  @Min(-180, { message: i18nMessage('validation.minimum', { min: -180 }) })
  @Max(180, { message: i18nMessage('validation.maximum', { max: 180 }) })
  longitude?: number;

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
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim()
        : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(200, {
    message: i18nMessage('validation.maxLength', { max: 200 }),
  })
  contactName?: string | null;

  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim()
        : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(20, { message: i18nMessage('validation.maxLength', { max: 20 }) })
  contactPhone?: string | null;

  @ApiPropertyOptional({ format: 'email' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim().toLowerCase()
        : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @IsEmail({}, { message: i18nMessage('validation.email') })
  contactEmail?: string | null;
}

export class SetWarehouseStatusDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(3, 500)
  reason!: string;
  @ApiProperty({ enum: WAREHOUSE_STATUSES })
  @IsEnum(WAREHOUSE_STATUSES, { message: i18nMessage('validation.enum') })
  status!: WarehouseStatus;
}

export class WarehouseListQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim()
        : value,
  )
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  declare cursor?: string;

  @ApiPropertyOptional({ enum: WAREHOUSE_STATUSES })
  @IsOptional()
  @IsEnum(WAREHOUSE_STATUSES, { message: i18nMessage('validation.enum') })
  status?: WarehouseStatus;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === ''
      ? null
      : typeof value === 'string'
        ? value.trim()
        : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  search?: string;
}

/** Re-export for convenience in MinLength usage */
export { MinLength };

export class ScheduleWarehouseDowntimeDto {
  @ApiProperty({ format: 'date-time' })
  @Type(() => Date)
  @IsDate()
  startAt!: Date;
  @ApiProperty({ format: 'date-time' })
  @Type(() => Date)
  @IsDate()
  endAt!: Date;
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(3, 500)
  reason!: string;
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  operationKey!: string;
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}
