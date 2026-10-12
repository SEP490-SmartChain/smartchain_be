import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsDate,
  IsInt,
  IsISO8601,
  IsOptional,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { i18nMessage } from '@smartchain/shared';
import type { WarehouseCalendar } from '../domain/warehouse.types';

export class WarehouseCalendarResponseDto implements WarehouseCalendar {
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ type: [Number] }) workingDays!: number[];
  @ApiProperty({ type: [String] }) closedDates!: string[];
  @ApiProperty() timeZone!: string;
  @ApiProperty() operatingStartMinute!: number;
  @ApiProperty() operatingEndMinute!: number;
  @ApiProperty() cutoffMinute!: number;
  @ApiProperty() dailyCapacity!: number;
  @ApiProperty({ format: 'date-time' }) checkedAt!: string;
  @ApiProperty({ format: 'date' }) localDate!: string;
  @ApiProperty() localMinute!: number;
  @ApiProperty() intakeEligible!: boolean;
  @ApiProperty() allocationEligible!: boolean;
  @ApiProperty() sameDayHandoverEligible!: boolean;
  @ApiProperty() capacityUsed!: number;
  @ApiProperty() capacityRemaining!: number;
  @ApiProperty({ type: [String] }) reasons!: string[];
}

export class WarehouseCalendarQueryDto {
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate({ message: i18nMessage('validation.isoDate') })
  at?: Date;
}

export class UpdateWarehouseCalendarDto {
  @ApiProperty({
    type: [Number],
    description: 'ISO weekdays: Monday=1, Sunday=7',
  })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMinSize(1, {
    message: i18nMessage('validation.arrayMinSize', { min: 1 }),
  })
  @ArrayMaxSize(7, {
    message: i18nMessage('validation.arrayMaxSize', { max: 7 }),
  })
  @ArrayUnique({ message: i18nMessage('validation.arrayUnique') })
  @IsInt({ each: true, message: i18nMessage('validation.integer') })
  @Min(1, {
    each: true,
    message: i18nMessage('validation.minimum', { min: 1 }),
  })
  @Max(7, {
    each: true,
    message: i18nMessage('validation.maximum', { max: 7 }),
  })
  workingDays!: number[];

  @ApiProperty({
    type: [String],
    description: 'Local closed dates, YYYY-MM-DD',
  })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMaxSize(366, {
    message: i18nMessage('validation.arrayMaxSize', { max: 366 }),
  })
  @ArrayUnique({ message: i18nMessage('validation.arrayUnique') })
  @IsISO8601(
    { strict: true },
    { each: true, message: i18nMessage('validation.isoDate') },
  )
  @Matches(/^(?!0000)\d{4}-\d{2}-\d{2}$/, {
    each: true,
    message: i18nMessage('validation.isoDate'),
  })
  closedDates!: string[];

  @ApiProperty({ minimum: 1 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2_147_483_647, {
    message: i18nMessage('validation.maximum', { max: 2147483647 }),
  })
  expectedVersion!: number;
}
