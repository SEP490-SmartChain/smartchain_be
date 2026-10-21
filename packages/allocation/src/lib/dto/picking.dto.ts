import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { i18nMessage } from '@orca/shared';

export class PickWaveDto {
  @ApiProperty()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  clientScanId!: string;
  @ApiProperty()
  @IsDateString({}, { message: i18nMessage('validation.isoDate') })
  cutoffAt!: string;
  @ApiProperty()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  assigneeId!: string;
}
export class PickScanDto {
  @ApiProperty()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  clientScanId!: string;
  @ApiProperty()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  expectedVersion!: number;
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  binScan!: string;
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  skuScan!: string;
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  lotScan!: string;
  @ApiProperty()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(1000000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  qty!: number;
}
export class PickQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  warehouseId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  cursor?: string;
}
