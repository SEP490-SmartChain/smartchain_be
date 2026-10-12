import { ApiProperty } from '@nestjs/swagger';
class ReceiptStockEffectDto {
  @ApiProperty({ format: 'uuid' }) stockId!: string;
  @ApiProperty({ format: 'uuid' }) binId!: string;
  @ApiProperty({ minimum: 1 }) quantity!: number;
}
class ReceiptStockBinDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: ['RECEIVING', 'QUARANTINE'] }) zoneType!: string;
}
export class ReceiptStockResponseDto {
  @ApiProperty({ format: 'uuid' }) receivingRecordId!: string;
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty({ minimum: 0 }) recognizedQty!: number;
  @ApiProperty({ type: [ReceiptStockEffectDto] })
  items!: ReceiptStockEffectDto[];
}
export class ReceiptStockStateDto extends ReceiptStockResponseDto {
  @ApiProperty({ enum: ['PENDING', 'REVIEW_REQUIRED', 'APPROVED'] })
  qcState!: string;
  @ApiProperty({ minimum: 1 }) receiptVersion!: number;
  @ApiProperty({ minimum: 1 }) receivedQty!: number;
  @ApiProperty({ minimum: 0 }) acceptedQty!: number;
  @ApiProperty({ minimum: 0 }) quarantinedQty!: number;
  @ApiProperty({ minimum: 0 }) rejectedQty!: number;
  @ApiProperty() canPost!: boolean;
  @ApiProperty({ type: [ReceiptStockBinDto] }) bins!: ReceiptStockBinDto[];
  @ApiProperty() moreBins!: boolean;
}
