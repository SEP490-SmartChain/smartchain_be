import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TIERS, type Tier } from '@orca/dispatch';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsUUID,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { OrderLookupItemDto } from './seller-freight.dto';

function orderKey(item?: { orderId?: unknown }): unknown {
  return typeof item?.orderId === 'string'
    ? item.orderId.toLowerCase()
    : item?.orderId;
}

export class DispatchSuggestionsDto {
  @ApiPropertyOptional({ type: Boolean, default: false })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  includeQuoteValidity?: boolean;

  @ApiProperty({ enum: TIERS })
  @IsIn(TIERS)
  deliveryTier!: Tier;

  @ApiProperty({ type: [OrderLookupItemDto], minItems: 1, maxItems: 10 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ArrayUnique(orderKey)
  @ValidateNested({ each: true })
  @Type(() => OrderLookupItemDto)
  items!: OrderLookupItemDto[];
}

export class DispatchSelectionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  orderId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  optionRef!: string;
}

export class ConfirmDispatchDto {
  @ApiProperty({ type: [DispatchSelectionDto], minItems: 1, maxItems: 100 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique(orderKey)
  @ValidateNested({ each: true })
  @Type(() => DispatchSelectionDto)
  items!: DispatchSelectionDto[];
}
