import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class TariffRevisionDto {
  @ApiProperty() @IsInt() @Min(1) @Max(2147483646) expectedVersion!: number;
}
export class TariffCloseDto extends TariffRevisionDto {
  @ApiProperty({ nullable: true })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/)
  expectedEffectiveTo: string | null = null;
  @ApiProperty({ description: 'End exclusive, UTC; must be in the future' })
  @IsDateString({ strict: true })
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/)
  effectiveTo!: string;
}
export class TariffListDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID('4') cursor?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;
}
export class ParcelPreviewDto {
  @ApiProperty() @IsUUID('4') packageId!: string;
  @ApiProperty() @IsUUID('4') warehouseId!: string;
  @ApiProperty() @Matches(/^[A-Za-z0-9_-]{1,20}$/) destinationProvince!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(2000000) weightGram!: number;
  @ApiProperty() @Matches(/^\d{1,4}(\.\d{1,2})?$/) lengthCm!: string;
  @ApiProperty() @Matches(/^\d{1,4}(\.\d{1,2})?$/) widthCm!: string;
  @ApiProperty() @Matches(/^\d{1,4}(\.\d{1,2})?$/) heightCm!: string;
  @ApiProperty() @IsIn(['OUTBOUND', 'RETURN']) direction:
    | 'OUTBOUND'
    | 'RETURN' = 'OUTBOUND';
  @ApiPropertyOptional() @IsOptional() @Matches(/^\d{1,14}$/) declaredValueVnd =
    '0';
}
export class RatingPreviewDto {
  @ApiProperty() @IsUUID('4') sellerTariffId!: string;
  @ApiProperty({
    description:
      'Preview only: negotiated shipment-count volume tier. Final caller must supply verified volume context.',
  })
  @IsInt()
  @Min(0)
  @Max(2147483646)
  volumeCount = 0;
  @ApiProperty({ type: [ParcelPreviewDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => ParcelPreviewDto)
  parcels!: ParcelPreviewDto[];
}
