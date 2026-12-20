import { ApiProperty } from '@nestjs/swagger';
export class ReturnLineResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) sourceId!: string;
  @ApiProperty({ format: 'uuid' }) lotId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty() requestedQty!: number;
  @ApiProperty() receivedQty!: number;
  @ApiProperty() restockedQty!: number;
  @ApiProperty() quarantinedQty!: number;
  @ApiProperty({ enum: ['PENDING', 'ACCEPTED', 'DAMAGED', 'UNKNOWN'] })
  classification!: string;
  @ApiProperty() reviewed!: boolean;
  @ApiProperty() hasEvidence!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  targetStockId!: string | null;
  @ApiProperty({ type: String, nullable: true }) reviewReason!: string | null;
}
export class ReturnHeaderResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty({ enum: ['POST_DELIVERY', 'FAILED_DELIVERY'] }) kind!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ format: 'date-time' }) requestedAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  arrivedAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  inspectionDueAt!: string | null;
  @ApiProperty() inspectionOverdue!: boolean;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  reverseLabelShipmentId!: string | null;
  @ApiProperty({ type: String, nullable: true }) reverseCarrierCode!:
    | string
    | null;
  @ApiProperty({ type: String, nullable: true }) reverseTrackingNumber!:
    | string
    | null;
  @ApiProperty({ type: String, nullable: true }) reverseShipmentStatus!:
    | string
    | null;
  @ApiProperty({ type: String, nullable: true }) warehouseNoticeStatus!:
    | string
    | null;
  @ApiProperty({ type: String, nullable: true }) reverseBookingState!:
    | string
    | null;
  @ApiProperty({ type: [ReturnLineResponseDto] })
  lines!: ReturnLineResponseDto[];
}
export class ReturnPageResponseDto {
  @ApiProperty({ type: [ReturnHeaderResponseDto] })
  items!: ReturnHeaderResponseDto[];
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) nextCursor!:
    | string
    | null;
}
export class ReturnEligibleSourceResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty() orderCode!: string;
  @ApiProperty() parcelSequenceNo!: number;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  deliveredAt!: string | null;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty() remainingQty!: number;
}
export class ReturnEligiblePageResponseDto {
  @ApiProperty({ type: [ReturnEligibleSourceResponseDto] })
  items!: ReturnEligibleSourceResponseDto[];
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) nextCursor!:
    | string
    | null;
}
export class ReturnPickupDefaultResponseDto {
  @ApiProperty() name!: string;
  @ApiProperty() phone!: string;
  @ApiProperty() address!: string;
  @ApiProperty() provinceCode!: string;
  @ApiProperty() wardCode!: string;
}
export class ReturnBinResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: ['STORAGE', 'QUARANTINE'] }) zoneType!: string;
}
export class ReturnBinPageResponseDto {
  @ApiProperty({ type: [ReturnBinResponseDto] }) items!: ReturnBinResponseDto[];
  @ApiProperty({
    description:
      'First 500 active options; no fabricated destination for omitted bins.',
  })
  truncated!: boolean;
}
export class ReturnOriginWarehouseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
}
export class ReturnOriginWarehousesViewDto {
  @ApiProperty({ type: [ReturnOriginWarehouseDto] })
  items!: ReturnOriginWarehouseDto[];
}
