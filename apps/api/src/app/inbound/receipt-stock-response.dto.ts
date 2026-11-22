import { ApiProperty } from '@nestjs/swagger';
class ReceiptStockEffectDto {
  @ApiProperty({ format: 'uuid' }) stockId!: string;
  @ApiProperty({ format: 'uuid' }) binId!: string;
  @ApiProperty({ minimum: 1 }) quantity!: number;
}
class ReceiptStockBinDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ format: 'uuid' }) zoneId!: string;
  @ApiProperty({ enum: ['RECEIVING', 'QUARANTINE'] }) zoneType!: string;
  @ApiProperty({ description: 'Maximum load in grams; exact integer string' })
  maxWeightG!: string;
  @ApiProperty({ description: 'Maximum volume in cubic metres' })
  maxVolumeM3!: string;
  @ApiProperty({ description: 'Remaining load in grams; exact integer string' })
  availableWeightG!: string;
  @ApiProperty({ description: 'Remaining volume in cubic metres' })
  availableVolumeM3!: string;
  @ApiProperty({ nullable: true, enum: ['WEIGHT', 'VOLUME', 'OWNER', 'ZONE'] })
  primaryBlocker!: string | null;
  @ApiProperty({ nullable: true, enum: ['WEIGHT', 'VOLUME', 'OWNER', 'ZONE'] })
  quarantineBlocker!: string | null;
}
class ReceiptStockLoadDto {
  @ApiProperty({ minimum: 1, description: 'Grams per unit' })
  unitWeightG!: number;
  @ApiProperty({ description: 'SKU length in centimetres' }) lengthCm!: string;
  @ApiProperty({ description: 'SKU width in centimetres' }) widthCm!: string;
  @ApiProperty({ description: 'SKU height in centimetres' }) heightCm!: string;
  @ApiProperty({ description: 'Stored physical volume per unit, cubic metres' })
  unitVolumeM3!: string;
  @ApiProperty({ minimum: 0 }) primaryQty!: number;
  @ApiProperty({ minimum: 0 }) quarantineQty!: number;
  @ApiProperty({ description: 'Includes mandatory shelf-life quarantine' })
  primaryRequiresQuarantine!: boolean;
}
class ReceiptStockZoneDto {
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
  @ApiProperty({ type: ReceiptStockLoadDto }) load!: ReceiptStockLoadDto;
  @ApiProperty({ type: [ReceiptStockZoneDto] }) zones!: ReceiptStockZoneDto[];
  @ApiProperty({ type: [ReceiptStockBinDto] }) bins!: ReceiptStockBinDto[];
  @ApiProperty() moreBins!: boolean;
}
class AutoReceiptStockReceivedDto {
  @ApiProperty({ format: 'uuid' }) receivingRecordId!: string;
  @ApiProperty({ minimum: 1 }) recognizedQty!: number;
}
class AutoReceiptStockPendingDto {
  @ApiProperty({ format: 'uuid' }) receivingRecordId!: string;
  @ApiProperty({
    enum: ['NO_RECEIVING_BIN', 'NO_QUARANTINE_BIN', 'STOCK_REJECTED'],
    description:
      'No eligible staging bin, or the chosen bin changed before posting; choose one by hand',
  })
  reason!: string;
}
export class AutoReceiptStockResponseDto {
  @ApiProperty({ type: [AutoReceiptStockReceivedDto] })
  received!: AutoReceiptStockReceivedDto[];
  @ApiProperty({ type: [AutoReceiptStockPendingDto] })
  pending!: AutoReceiptStockPendingDto[];
}
