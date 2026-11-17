import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class RateCsvPreviewDto {
  @ApiProperty({
    description: 'CSV file bytes decoded as UTF-8; maximum 1 MiB.',
  })
  @IsString()
  @MaxLength(1_048_576)
  csv!: string;

  @ApiProperty({ example: 'GHTK' })
  @IsString()
  @MaxLength(30)
  carrierCode!: string;

  @ApiPropertyOptional({
    default: true,
    description: 'Set true for demo/public example data.',
  })
  @IsOptional()
  @IsBoolean()
  isSample = true;
}

export class RateSnapshotListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  carrierId?: string;

  @ApiPropertyOptional({ default: 100, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit = 100;
}

export class RateScenarioListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  carrierId?: string;
}

export class RateCollectionRunDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  carrierAccountId!: string;
}

export class CreateRateCollectionScenarioDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  serviceId!: string;

  @ApiProperty({ minLength: 3, maxLength: 120 })
  @IsString()
  @Length(3, 120)
  name!: string;

  @ApiProperty({ maxLength: 80 })
  @IsString()
  @Length(1, 80)
  originZone!: string;

  @ApiProperty({ maxLength: 80 })
  @IsString()
  @Length(1, 80)
  destZone!: string;

  @ApiProperty({ enum: ['WARD', 'COMMUNE'] })
  @IsIn(['WARD', 'COMMUNE'])
  receiverArea!: 'WARD' | 'COMMUNE';

  @ApiProperty({ maxLength: 32 })
  @IsString()
  @Length(1, 32)
  originDivisionCode!: string;

  @ApiProperty({ maxLength: 32 })
  @IsString()
  @Length(1, 32)
  destinationDivisionCode!: string;

  @ApiProperty({ minimum: 1, maximum: 2000000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2000000)
  weightG!: number;

  @ApiProperty({ minimum: 1, maximum: 500 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  lengthCm!: number;

  @ApiProperty({ minimum: 1, maximum: 500 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  widthCm!: number;

  @ApiProperty({ minimum: 1, maximum: 500 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  heightCm!: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 1000000000000, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000000000000)
  declaredValueVnd = 0;

  @ApiPropertyOptional({ minimum: 0, maximum: 1000000000000, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000000000000)
  codValueVnd = 0;
}

export class UpdateRateCollectionScenarioDto extends CreateRateCollectionScenarioDto {
  @ApiProperty({ format: 'date-time' })
  @IsString()
  @Length(20, 40)
  expectedUpdatedAt!: string;

  @ApiProperty()
  @IsBoolean()
  isActive!: boolean;
}

export class UpdateRateCollectionScenarioStatusDto {
  @ApiProperty()
  @IsBoolean()
  isActive!: boolean;

  @ApiProperty({ format: 'date-time' })
  @IsString()
  @Length(20, 40)
  expectedUpdatedAt!: string;
}
