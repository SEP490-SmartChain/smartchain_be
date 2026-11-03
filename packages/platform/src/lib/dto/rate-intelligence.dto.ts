import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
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
