import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  ValidateIf,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

class PackedContentDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') itemId!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(1000000) qty!: number;
}
class MaterialDto {
  @ApiProperty() @Matches(/^[A-Z0-9_-]{1,40}$/) materialCode!: string;
  @ApiProperty() @Matches(/^[1-9]\d{0,5}$/) qty!: string;
  @ApiProperty() @Matches(/^UNIT$/) unit!: string;
}
export class PackParcelDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationId!: string;
  @ApiProperty() @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty() @IsInt() @Min(1) @Max(1000000) actualWeightG!: number;
  @ApiProperty()
  @Matches(/^[1-9]\d{0,3}(?:\.\d{1,2})?$|^0\.(?:0[1-9]|[1-9]\d?)$/)
  actualLengthCm!: string;
  @ApiProperty()
  @Matches(/^[1-9]\d{0,3}(?:\.\d{1,2})?$|^0\.(?:0[1-9]|[1-9]\d?)$/)
  actualWidthCm!: string;
  @ApiProperty()
  @Matches(/^[1-9]\d{0,3}(?:\.\d{1,2})?$|^0\.(?:0[1-9]|[1-9]\d?)$/)
  actualHeightCm!: string;
  @ApiProperty({ type: [PackedContentDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique((v: PackedContentDto) => v.itemId)
  @ValidateNested({ each: true })
  @Type(() => PackedContentDto)
  contents!: PackedContentDto[];
  @ApiProperty({ type: [MaterialDto] })
  @IsArray()
  @ArrayMaxSize(30)
  @ArrayUnique((v: MaterialDto) => v.materialCode)
  @ValidateNested({ each: true })
  @Type(() => MaterialDto)
  materials!: MaterialDto[];
}
export class CreateManifestDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationId!: string;
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  shipmentIds!: string[];
}
export class SignManifestDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationId!: string;
  @ApiProperty({ minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  confirmedParcelCount!: number;
  @ApiPropertyOptional({
    description:
      'Carrier-issued receipt number, only when supplied. Not the ORCA manifest code.',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(120)
  carrierAckRef?: string;
  @ApiProperty()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  carrierSignerName!: string;
  @ApiProperty({
    description:
      'Private uploaded photograph of the signed handover document; verified before physical handover.',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  evidenceKey!: string;
}
export class RemoveManifestShipmentDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') shipmentId!: string;
}
export class WarehouseOperationView {
  @ApiProperty() id!: string;
  @ApiProperty() status!: string;
}
