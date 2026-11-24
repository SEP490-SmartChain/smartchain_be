import { ApiProperty } from '@nestjs/swagger';
export class PutawayWaitingItemDto {
  @ApiProperty({ format: 'uuid' }) receivingRecordId!: string;
  @ApiProperty() asnCode!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty({ description: 'Exact total grams for the unplanned quantity' })
  weightG!: string;
  @ApiProperty({
    description: 'Exact total cubic metres for the unplanned quantity',
  })
  volumeM3!: string;
  @ApiProperty({ nullable: true }) fromBinCode!: string | null;
  @ApiProperty({
    enum: [
      'STOCK_REQUIRED',
      'CAPACITY_REQUIRED',
      'PLANNING',
      'QUARANTINED',
      'INELIGIBLE',
      'SOURCE_UNAVAILABLE',
    ],
  })
  reason!: string;
}
export class PutawayWaitingListDto {
  @ApiProperty({ type: [PutawayWaitingItemDto] })
  items!: PutawayWaitingItemDto[];
  @ApiProperty({ nullable: true, format: 'uuid' }) nextCursor!: string | null;
}
export class PutawayTaskDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: ['OPEN', 'ASSIGNED', 'COMPLETED', 'CANCELLED'] })
  status!: string;
  @ApiProperty() qty!: number;
  @ApiProperty() confirmedQty!: number;
  @ApiProperty({ format: 'uuid', nullable: true }) assigneeId!: string | null;
  @ApiProperty() fromBinCode!: string;
  @ApiProperty() toBinCode!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() lotCode!: string;
}
export class PutawayListDto {
  @ApiProperty({ type: [PutawayTaskDto] }) items!: PutawayTaskDto[];
  @ApiProperty() moreTasks!: boolean;
  @ApiProperty({ nullable: true, format: 'uuid' }) nextCursor!: string | null;
}
export class PutawayResultDto {
  @ApiProperty({ format: 'uuid' }) taskId!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: ['ASSIGNED', 'COMPLETED'] }) status!: string;
  @ApiProperty() confirmedQty!: number;
  @ApiProperty({ format: 'uuid' }) assigneeId!: string;
}
export class PutawayStaffDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fullName!: string;
}

export class PutawayPlacementOptionDto {
  @ApiProperty() code!: string;
  @ApiProperty({ type: String, nullable: true }) barcode!: string | null;
  @ApiProperty() maxQty!: number;
}
export class PutawayPlacementOptionsDto {
  @ApiProperty({ format: 'uuid' }) taskId!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ type: String, nullable: true }) suggestedBinBarcode!:
    | string
    | null;
  @ApiProperty({ type: [PutawayPlacementOptionDto] })
  items!: PutawayPlacementOptionDto[];
}
export class PutawayPlacementHistoryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() binCode!: string;
  @ApiProperty() qty!: number;
  @ApiProperty({ format: 'uuid' }) actorId!: string;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}
