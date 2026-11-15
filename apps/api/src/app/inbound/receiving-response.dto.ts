import { ApiProperty } from '@nestjs/swagger';

class CountLotResponseDto {
  @ApiProperty({ format: 'uuid' }) recordId!: string;
  @ApiProperty({ format: 'uuid' }) lotId!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty({ enum: ['UNSPECIFIED', 'PACKAGING', 'RECEIVING'] })
  lotCodeSource!: string;
  @ApiProperty() receivedQty!: number;
  @ApiProperty() quarantinedQty!: number;
  @ApiProperty() qcState!: string;
  @ApiProperty({ type: String, format: 'date', nullable: true })
  manufacturedOn!: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) expiresOn!:
    | string
    | null;
  @ApiProperty() lotStatus!: string;
}

export class ReceiptCountResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty({ format: 'uuid' }) inboundLineId!: string;
  @ApiProperty() receivedQty!: number;
  @ApiProperty() receiptVersion!: number;
  @ApiProperty({ format: 'date-time' }) countedAt!: Date;
  @ApiProperty({ type: [CountLotResponseDto] }) lots!: CountLotResponseDto[];
}

class ReceivingLineResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() lineNo!: number;
  @ApiProperty() sku!: string;
  @ApiProperty({ type: String, nullable: true }) barcode!: string | null;
  @ApiProperty() productName!: string;
  @ApiProperty({ minimum: 1, maximum: 1000000 }) declaredQty!: number;
  @ApiProperty() trackLot!: boolean;
  @ApiProperty() manufactureRequired!: boolean;
  @ApiProperty() trackExpiry!: boolean;
  @ApiProperty({ type: Number, nullable: true }) shelfLifeDays!: number | null;
  @ApiProperty() minInboundShelfLifePct!: number;
  @ApiProperty({ type: ReceiptCountResponseDto, nullable: true })
  count!: ReceiptCountResponseDto | null;
}

class LastReceiptReviewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['APPROVE', 'RETURN'] }) decision!: string;
  @ApiProperty() reason!: string;
  @ApiProperty() receiptVersion!: number;
  @ApiProperty({ format: 'date-time' }) reviewedAt!: Date;
}

export class ReceivingStateResponseDto {
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty() version!: number;
  @ApiProperty() receivingRound!: number;
  @ApiProperty({ type: LastReceiptReviewDto, nullable: true })
  lastReview!: LastReceiptReviewDto | null;
  @ApiProperty() status!: string;
  @ApiProperty({ format: 'uuid' }) asnId!: string;
  @ApiProperty() asnCode!: string;
  @ApiProperty({ minimum: 1, maximum: 1000 }) cartonCount!: number;
  @ApiProperty() asnStatus!: string;
  @ApiProperty({ type: [ReceivingLineResponseDto] })
  lines!: ReceivingLineResponseDto[];
}
