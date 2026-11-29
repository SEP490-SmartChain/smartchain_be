import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateIf,
  ValidateNested,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

const INPUT_VND_REGEX = /^(0|[1-9]\d{0,11})$/;

@ValidatorConstraint({ name: 'uniqueStringArray', async: false })
class UniqueStringArrayConstraint implements ValidatorConstraintInterface {
  validate(values: unknown): boolean {
    if (!Array.isArray(values)) return true;
    return new Set(values).size === values.length;
  }

  defaultMessage(): string {
    return 'orderIds must not contain duplicate values';
  }
}

@ValidatorConstraint({ name: 'uniqueLookupOrderIds', async: false })
class UniqueLookupOrderIdsConstraint implements ValidatorConstraintInterface {
  validate(items: unknown): boolean {
    if (!Array.isArray(items)) return true;
    const ids = items
      .map((item) =>
        item && typeof item === 'object'
          ? (item as { orderId?: unknown }).orderId
          : undefined,
      )
      .filter((id): id is string => typeof id === 'string');
    return new Set(ids).size === ids.length;
  }

  defaultMessage(): string {
    return 'items must not contain duplicate orderId values';
  }
}

@ValidatorConstraint({ name: 'uniqueAssumptionParcels', async: false })
class UniqueAssumptionParcelsConstraint
  implements ValidatorConstraintInterface
{
  validate(assumptions: unknown): boolean {
    if (!Array.isArray(assumptions)) return true;
    const keys = assumptions.map((item) => {
      if (!item || typeof item !== 'object') return Symbol('invalid');
      const foId = (item as { fulfillmentOrderId?: unknown })
        .fulfillmentOrderId;
      return foId === null ? '__NULL_UNALLOCATED__' : String(foId);
    });
    return new Set(keys).size === keys.length;
  }

  defaultMessage(): string {
    return 'assumptions must not contain duplicate fulfillmentOrderId values';
  }
}

export class ParcelDimensionsDto {
  @ApiProperty({ minimum: 1, maximum: 1_000_000, example: 500 })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  weightG!: number;

  @ApiProperty({ minimum: 1, maximum: 1_000, example: 20 })
  @IsInt()
  @Min(1)
  @Max(1_000)
  lengthCm!: number;

  @ApiProperty({ minimum: 1, maximum: 1_000, example: 15 })
  @IsInt()
  @Min(1)
  @Max(1_000)
  widthCm!: number;

  @ApiProperty({ minimum: 1, maximum: 1_000, example: 10 })
  @IsInt()
  @Min(1)
  @Max(1_000)
  heightCm!: number;

  @ApiProperty({ minimum: 1, maximum: 1_000_000, example: 1 })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  itemCount!: number;
}

export class EstimateRequestDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  originWarehouseId!: string;

  @ApiProperty({ example: '01' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  toProvinceCode!: string;

  @ApiProperty({ example: '01001' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  toWardCode!: string;

  @ApiProperty({ type: ParcelDimensionsDto })
  @ValidateNested()
  @Type(() => ParcelDimensionsDto)
  parcel!: ParcelDimensionsDto;

  @ApiProperty({ example: '200000', pattern: '^(0|[1-9]\\d{0,11})$' })
  @IsString()
  @Matches(INPUT_VND_REGEX)
  declaredValueVnd!: string;

  @ApiProperty({ example: '200000', pattern: '^(0|[1-9]\\d{0,11})$' })
  @IsString()
  @Matches(INPUT_VND_REGEX)
  codVnd!: string;
}

class DispatchReviewProjectionDto {
  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      'Include the persisted Seller approval and packed review states per parcel.',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  includeDispatchReview?: boolean;
}

export class OrderStatusRequestDto extends DispatchReviewProjectionDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: 100,
    description: 'Unique order UUIDs to project freight status.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  @Validate(UniqueStringArrayConstraint)
  orderIds!: string[];
}

export class OrderLookupAssumptionDto {
  @ApiProperty({ nullable: true, format: 'uuid' })
  @ValidateIf((_, value) => value !== null)
  @IsUUID('4')
  fulfillmentOrderId!: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  originWarehouseId?: string;

  @ApiPropertyOptional({ type: ParcelDimensionsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ParcelDimensionsDto)
  parcel?: ParcelDimensionsDto;
}

export class OrderLookupItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  orderId!: string;

  @ApiPropertyOptional({ type: [OrderLookupAssumptionDto], maxItems: 10 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => OrderLookupAssumptionDto)
  @Validate(UniqueAssumptionParcelsConstraint)
  assumptions?: OrderLookupAssumptionDto[];
}

export class OrderLookupRequestDto extends DispatchReviewProjectionDto {
  @ApiProperty({
    type: [OrderLookupItemDto],
    minItems: 1,
    maxItems: 5,
    description: 'Unique order items to look up outbound freight.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => OrderLookupItemDto)
  @Validate(UniqueLookupOrderIdsConstraint)
  items!: OrderLookupItemDto[];
}

export class OriginDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
}

export class OriginListResponseDto {
  @ApiProperty({ type: [OriginDto] }) items!: OriginDto[];
}

export class FreightSubtotalGroupDto {
  @ApiProperty({ example: 1 }) count!: number;
  @ApiProperty({ nullable: true, example: '35000' }) subtotalVnd!:
    | string
    | null;
}

export class OrderFreightRowSwaggerDto {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ enum: ['NOT_FOUND', 'VISIBLE'] }) state!:
    | 'NOT_FOUND'
    | 'VISIBLE';
  @ApiPropertyOptional({ example: 1 }) orderVersion?: number;
  @ApiPropertyOptional({ example: 'rev-1' }) sourceRevision?: string;
  @ApiPropertyOptional({ format: 'date-time' }) asOf?: string;
  @ApiPropertyOptional({ nullable: true, example: 1 }) parcelCount?:
    | number
    | null;
  @ApiPropertyOptional({ type: FreightSubtotalGroupDto })
  recorded?: FreightSubtotalGroupDto;
  @ApiPropertyOptional({ type: FreightSubtotalGroupDto })
  estimated?: FreightSubtotalGroupDto;
  @ApiPropertyOptional({
    type: [Object],
    description:
      'Per-parcel freight projection. Parcels with confirmed/issued outbound shipments also include trackingNumber and optional carrierCode. With includeDispatchReview, allocated sales parcels include their parcelNumber. APPROVED carries amountVnd and optional bookingState; REVIEW_REQUIRED carries reason, previousAmountVnd, newAmountVnd and canChoose.',
  })
  parcels?: unknown[];
}

export class OrderFreightBatchResponseDto {
  @ApiProperty({ type: [OrderFreightRowSwaggerDto] })
  items!: OrderFreightRowSwaggerDto[];
}

export class EstimateResultSwaggerDto {
  @ApiProperty({ enum: ['ONE_PARCEL_ASSUMPTION'] })
  basis!: 'ONE_PARCEL_ASSUMPTION';
  @ApiProperty({ type: OriginDto }) origin!: OriginDto;
  @ApiProperty({ type: EstimateRequestDto }) input!: EstimateRequestDto;
  @ApiProperty({ format: 'date-time' }) quotedAt!: string;
  @ApiProperty({ format: 'date-time' }) refreshAfter!: string;
  @ApiProperty({ type: [Object] }) tiers!: unknown[];
}
