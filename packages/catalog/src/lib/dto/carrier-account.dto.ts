import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { DeploymentEnvironment, CarrierAccountStatus } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import type { carrierAccountProjection } from '../repositories/prisma-carrier-account.repository';

export type CarrierAccountView = Prisma.CarrierAccountGetPayload<{
  select: typeof carrierAccountProjection;
}>;
export interface CarrierAccountPage {
  readonly items: CarrierAccountView[];
  readonly pagination: {
    readonly limit: number;
    readonly hasNext: boolean;
    readonly nextCursor: string | null;
  };
}
export interface CarrierAccountWarehousePage {
  readonly items: Array<{ id: string; code: string; name: string }>;
  readonly pagination: {
    readonly limit: number;
    readonly hasNext: boolean;
    readonly nextCursor: string | null;
  };
}
export class CarrierAccountTestResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['CONNECTED', 'FAILED'] }) status!:
    | 'CONNECTED'
    | 'FAILED';
  @ApiProperty() latencyMs!: number;
}
export class CarrierAccountResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ format: 'uuid' }) carrierId!: string;
  @ApiProperty({ enum: DeploymentEnvironment })
  environment!: DeploymentEnvironment;
  @ApiProperty() authType!: string;
  @ApiPropertyOptional({ nullable: true }) maskedPreview!: string | null;
  @ApiProperty({ type: Object }) pickupMapping!: Prisma.JsonValue;
  @ApiProperty({ enum: CarrierAccountStatus }) status!: CarrierAccountStatus;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  lastHealthAt!: Date | null;
  @ApiProperty() keyVersion!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
  @ApiProperty({ type: Object }) orcaCarrier!: { code: string; name: string };
}
export class CarrierAccountWarehouseResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
}

export class CarrierAccountCredentialsDto {
  @ApiProperty({ minLength: 4, maxLength: 500, writeOnly: true })
  @IsString()
  @Length(4, 500)
  apiToken!: string;
  @ApiPropertyOptional({ minLength: 1, maxLength: 50, writeOnly: true })
  @IsOptional()
  @IsString()
  @Length(1, 50)
  @Matches(/^[A-Za-z0-9_-]+$/)
  shopId?: string;
  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 50,
    description: 'GHTK shop/partner code sent as the X-Client-Source header',
  })
  @IsOptional()
  @IsString()
  @Length(1, 50)
  @Matches(/^[A-Za-z0-9_-]+$/)
  partnerCode?: string;
}

export class CreateCarrierAccountDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() warehouseId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() carrierId!: string;
  // Environment is not client input: the server applies CARRIER_ENVIRONMENT.
  @ApiProperty({ type: CarrierAccountCredentialsDto })
  @IsObject()
  @ValidateNested()
  @Type(() => CarrierAccountCredentialsDto)
  credentials!: CarrierAccountCredentialsDto;
  @ApiProperty({
    description:
      'GHN: shop_id. GHTK: pick_name, pick_tel, pick_address, pick_province, pick_district, pick_ward.',
  })
  @IsObject()
  pickupMapping!: Record<string, string>;
}

export class UpdateCarrierAccountDto {
  @ApiPropertyOptional({ type: CarrierAccountCredentialsDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => CarrierAccountCredentialsDto)
  credentials?: CarrierAccountCredentialsDto;
  @ApiPropertyOptional() @IsOptional() @IsObject() pickupMapping?: Record<
    string,
    string
  >;
}

export class CarrierAccountListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  carrierId?: string;
  @ApiPropertyOptional({ enum: DeploymentEnvironment })
  @IsOptional()
  @IsEnum(DeploymentEnvironment)
  environment?: DeploymentEnvironment;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  cursor?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;
}
