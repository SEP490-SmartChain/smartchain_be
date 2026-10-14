import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class InventoryNotificationSettingDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() tenantId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() warehouseId?: string;
  @ApiProperty({ minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedVersion!: number;
  @ApiProperty() @IsBoolean() expiryEnabled!: boolean;
  @ApiProperty() @IsBoolean() lowStockEnabled!: boolean;
  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 36500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(36500)
  warningDays?: number | null;
  @ApiPropertyOptional({ default: 0, minimum: 0, maximum: 365 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  transitDays?: number;
  @ApiPropertyOptional({ default: 5, minimum: 0, maximum: 365 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  bufferDays?: number;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsEmail()
  emailRecipient?: string | null;
  @ApiPropertyOptional({ nullable: true, pattern: '^\\+?[0-9]{8,15}$' })
  @IsOptional()
  @Matches(/^\+?[0-9]{8,15}$/)
  zaloRecipient?: string | null;
  @ApiPropertyOptional({ type: [String], enum: ['EMAIL', 'ZALO'] })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(2)
  @IsIn(['EMAIL', 'ZALO'], { each: true })
  channels?: string[];
}

export class InventoryNotificationSettingScopeDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() tenantId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() warehouseId?: string;
}

export interface InventoryNotificationSettingView {
  tenantId: string | null;
  warehouseId: string | null;
  version: number;
  expiryEnabled: boolean;
  lowStockEnabled: boolean;
  lowStockAvailable: boolean;
  warningDays: number | null;
  transitDays: number;
  bufferDays: number;
  emailRecipient: string | null;
  zaloRecipient: string | null;
  channels: string[];
  updatedAt: string | null;
}
