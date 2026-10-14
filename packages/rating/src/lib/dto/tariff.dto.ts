import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsDefined,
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

export class PolicyDto {
  @ApiProperty() @IsIn([1]) version = 1 as const;
  @ApiProperty({ description: 'cm³/kg' })
  @IsInt()
  @Min(1)
  @Max(100000)
  divisor!: number;
  @ApiProperty() @IsInt() @Min(1) @Max(100000) roundingGram!: number;
  @ApiProperty() @Matches(/^\d{1,12}$/) returnFeeVnd!: string;
  @ApiProperty({
    description: 'Declared-value fee in parts per million; no insurance',
  })
  @IsInt()
  @Min(0)
  @Max(1000000)
  declaredValuePpm!: number;
}
export class BandDto {
  @ApiProperty() @IsInt() @Min(0) @Max(2000000) minWeightG!: number;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2000001)
  maxWeightG: number | null = null;
  @ApiProperty() @IsInt() @Min(1) @Max(2000000) includedWeightG!: number;
  @ApiProperty() @IsInt() @Min(1) @Max(2000000) stepWeightG!: number;
  @ApiProperty() @Matches(/^\d{1,12}$/) basePriceVnd!: string;
  @ApiProperty() @Matches(/^\d{1,12}$/) stepPriceVnd!: string;
}
export class PurchaseTariffDto {
  @ApiProperty() @IsUUID('4') carrierId!: string;
  @ApiProperty() @IsUUID('4') serviceId!: string;
  @ApiProperty() @Matches(/^[A-Z0-9_-]{1,40}$/) zone!: string;
  @ApiProperty()
  @IsDateString({ strict: true })
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/)
  effectiveFrom!: string;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/)
  effectiveTo: string | null = null;
  @ApiProperty() @IsInt() @Min(0) @Max(2147483646) volumeTierMin = 0;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2147483647)
  volumeTierMax: number | null = null;
  @ApiProperty({ type: PolicyDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => PolicyDto)
  policy!: PolicyDto;
  @ApiProperty({ type: [BandDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => BandDto)
  bands!: BandDto[];
}
export class SellerBandDto extends BandDto {
  @ApiProperty() @IsIn(['OUTBOUND', 'RETURN']) direction:
    | 'OUTBOUND'
    | 'RETURN' = 'OUTBOUND';
  @ApiProperty()
  @IsIn(['INTRA_PROVINCE', 'INTRA_REGION', 'INTER_REGION'])
  laneCode!: string;
  @ApiProperty({ type: PolicyDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => PolicyDto)
  policy!: PolicyDto;
  @ApiProperty({
    description:
      'Reference carrier published list price for the same base band',
  })
  @Matches(/^\d{1,12}$/)
  referenceBaseVnd!: string;
  @ApiProperty() @Matches(/^\d{1,12}$/) referenceStepVnd!: string;
}
export class SellerTariffDto {
  @ApiProperty() @Matches(/^[A-Z0-9_-]{1,40}$/) code!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(2147483647) versionNo!: number;
  @ApiProperty()
  @IsDateString({ strict: true })
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/)
  effectiveFrom!: string;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/)
  effectiveTo: string | null = null;
  @ApiProperty({
    description:
      'Evidence/version of the carrier list used as the sell-price ceiling',
  })
  @IsString()
  @MaxLength(300)
  referenceSource!: string;
  @ApiProperty({ type: [SellerBandDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SellerBandDto)
  bands!: SellerBandDto[];
}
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
export class UpdatePurchaseTariffDto extends PurchaseTariffDto {
  @ApiProperty() @IsInt() @Min(1) @Max(2147483646) expectedVersion!: number;
}
export class UpdateSellerTariffDto extends SellerTariffDto {
  @ApiProperty() @IsInt() @Min(1) @Max(2147483646) expectedVersion!: number;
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
