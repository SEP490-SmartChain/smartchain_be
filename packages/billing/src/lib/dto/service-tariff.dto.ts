import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { SERVICE_FEE_UNITS, type ServiceFeeType } from '@orca/shared';

import type { ServicePriceLine } from '../domain/service-pricing';

export class ServiceTariffLineDto implements ServicePriceLine {
  @ApiProperty({ enum: Object.keys(SERVICE_FEE_UNITS) })
  @IsIn(Object.keys(SERVICE_FEE_UNITS))
  feeType!: ServiceFeeType;
  @ApiProperty() @IsString() @MaxLength(20) unit!: string;
  @ApiProperty({ example: '0' })
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/)
  lowerBound!: string;
  @ApiProperty({ nullable: true })
  @IsOptional()
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/)
  upperBound!: string | null;
  @ApiProperty({ example: '8000' })
  @Matches(/^(0|[1-9]\d{0,19})$/)
  unitPriceVnd!: string;
  @ApiProperty({ enum: ['CEIL_VND'] })
  @IsIn(['CEIL_VND'])
  rounding!: 'CEIL_VND';
}

export class WriteServiceTariffDto {
  @ApiProperty() @Matches(/^[A-Z][A-Z0-9_-]{1,63}$/) code!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(2147483647) versionNo!: number;
  @ApiProperty() @IsDateString({ strict: true }) effectiveFrom!: string;
  @ApiProperty({ nullable: true })
  @IsOptional()
  @IsDateString({ strict: true })
  effectiveTo!: string | null;
  @ApiProperty({ type: [ServiceTariffLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ServiceTariffLineDto)
  lines!: ServiceTariffLineDto[];
  @ApiProperty() @IsString() @Matches(/\S/) @MaxLength(500) reason!: string;
}

export class ReviseServiceTariffDto {
  @ApiProperty() @IsDateString({ strict: true }) expectedUpdatedAt!: string;
  @ApiProperty() @IsString() @Matches(/\S/) @MaxLength(500) reason!: string;
}

export class UpdateServiceTariffDto extends WriteServiceTariffDto {
  @ApiProperty() @IsDateString({ strict: true }) expectedUpdatedAt!: string;
}

export class CloseServiceTariffDto extends ReviseServiceTariffDto {
  @ApiProperty() @IsDateString({ strict: true }) effectiveTo!: string;
}

export class ListServiceTariffsDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() cursor?: string;
  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}
