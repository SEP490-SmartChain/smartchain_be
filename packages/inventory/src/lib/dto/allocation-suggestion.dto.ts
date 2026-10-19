import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class AllocationSuggestionQueryDto {
  @ApiProperty({
    description: 'Unique product identifier',
    format: 'uuid',
    example: '11111111-2222-3333-4444-555555555555',
  })
  @IsUUID()
  productId!: string;

  @ApiProperty({
    description: 'Total quantity of SKU to allocate across warehouses',
    minimum: 1,
    maximum: 1000000,
    example: 1000,
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  totalQuantity!: number;

  @ApiPropertyOptional({
    description:
      'Expected expiration date of the product lot (ISO date string YYYY-MM-DD)',
    nullable: true,
    format: 'date',
    example: '2027-06-30',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  declaredExpiryOn?: string;
}

export class WarehouseAllocationResponseDto {
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ example: 'WH-HAN' }) warehouseCode!: string;
  @ApiProperty({ example: 'Kho Hà Nội' }) warehouseName!: string;
  @ApiProperty({ example: 'NORTH' }) region!: string;
  @ApiProperty({ example: 12.5 }) dailyVelocity!: number;
  @ApiProperty({ example: 45.0 }) sharePercent!: number;
  @ApiProperty({ example: 450 }) suggestedQty!: number;
  @ApiProperty({ example: false }) cappedByExpiry!: boolean;
  @ApiPropertyOptional({ nullable: true, example: 500 })
  maxSellableBeforeExpiry!: number | null;
  @ApiProperty({ example: 0 }) redistributedQty!: number;
}

export class AllocationSuggestionResponseDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ example: 'SKU-COSMETIC-01' }) sku!: string;
  @ApiProperty({ example: 'Son Dưỡng Hữu Cơ' }) productName!: string;
  @ApiProperty({ example: 1000 }) totalQuantity!: number;
  @ApiPropertyOptional({ nullable: true, example: '2027-06-30' })
  declaredExpiryOn!: string | null;
  @ApiPropertyOptional({ nullable: true, example: 250 })
  daysUntilExpiry!: number | null;
  @ApiProperty({ example: true }) hasSufficientHistory!: boolean;
  @ApiProperty({
    enum: ['HISTORICAL_VELOCITY_30D', 'CONFIGURED_REGIONAL_BASELINE'],
    example: 'HISTORICAL_VELOCITY_30D',
  })
  basis!: 'HISTORICAL_VELOCITY_30D' | 'CONFIGURED_REGIONAL_BASELINE';
  @ApiProperty({ type: [WarehouseAllocationResponseDto] })
  allocations!: WarehouseAllocationResponseDto[];
  @ApiProperty({ type: [String], example: [] }) warnings!: string[];
  @ApiProperty({ minimum: 0, example: 67 }) unallocatedQuantity!: number;
}

export class RunningLowItemResponseDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ example: 'SKU-COSMETIC-01' }) sku!: string;
  @ApiProperty({ example: 'Son Dưỡng Hữu Cơ' }) productName!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ example: 'WH-HAN' }) warehouseCode!: string;
  @ApiProperty({ example: 'Kho Hà Nội' }) warehouseName!: string;
  @ApiProperty({ example: 'NORTH' }) region!: string;
  @ApiProperty({ example: 20 }) availableStock!: number;
  @ApiProperty({ example: 5.5 }) dailyVelocity!: number;
  @ApiProperty({ example: 3.6 }) daysOfStockLeft!: number;
  @ApiProperty({ example: 7 }) thresholdDays!: number;
  @ApiProperty({ example: 2 }) transitDays!: number;
  @ApiProperty({ example: 5 }) bufferDays!: number;
  @ApiProperty({ example: 96 }) suggestedReplenishmentQty!: number;
  @ApiProperty({ enum: ['CRITICAL', 'WARNING', 'HEALTHY'], example: 'WARNING' })
  urgencyLevel!: 'CRITICAL' | 'WARNING' | 'HEALTHY';
}
