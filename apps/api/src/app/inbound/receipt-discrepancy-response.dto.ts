import { ApiProperty } from '@nestjs/swagger';
export class ReceiptDiscrepancyResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) inboundLineId!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) receivingRecordId!:
    | string
    | null;
  @ApiProperty({
    enum: ['SHORT', 'OVER', 'DAMAGED', 'SHORT_SHELF_LIFE', 'OTHER'],
  })
  discrepancyType!: string;
  @ApiProperty({ minimum: 1 }) qty!: number;
  @ApiProperty() reason!: string;
  @ApiProperty({ type: [String] }) photoIds!: string[];
  @ApiProperty({ minimum: 2 }) receiptVersion!: number;
  @ApiProperty({ enum: ['OPEN', 'APPROVED', 'REJECTED'] }) status!: string;
  @ApiProperty({ format: 'date-time' }) reportedAt!: Date;
}
export class DiscrepancyExceptionDto {
  @ApiProperty() lotCode!: string;
  @ApiProperty({ format: 'uuid' }) receivingRecordId!: string;
  @ApiProperty({ enum: ['DAMAGED', 'SHORT_SHELF_LIFE', 'OTHER'] })
  discrepancyType!: string;
  @ApiProperty() qty!: number;
  @ApiProperty() reason!: string;
  @ApiProperty({ type: [String] }) photoIds!: string[];
}
export class DiscrepancyVarianceDto {
  @ApiProperty({ enum: ['SHORT', 'OVER'] }) discrepancyType!: string;
  @ApiProperty({ minimum: 1, maximum: 1000000 }) qty!: number;
}
export class DiscrepancyLineDto {
  @ApiProperty({ format: 'uuid' }) inboundLineId!: string;
  @ApiProperty() lineNo!: number;
  @ApiProperty({
    nullable: true,
    description:
      'Always null. Raw seller declarations are withheld from warehouse clients.',
  })
  declaredQty!: number | null;
  @ApiProperty({
    type: DiscrepancyVarianceDto,
    nullable: true,
    description:
      'Server-derived exception after all count/QC is complete; never client-calculated from seller declarations.',
  })
  variance!: DiscrepancyVarianceDto | null;
  @ApiProperty({ nullable: true }) receivedQty!: number | null;
  @ApiProperty({ type: [DiscrepancyExceptionDto] })
  exceptions!: DiscrepancyExceptionDto[];
}
export class ReceiptDiscrepancyStateDto {
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty() receiptVersion!: number;
  @ApiProperty({ format: 'uuid' }) asnId!: string;
  @ApiProperty() asnStatus!: string;
  @ApiProperty() ready!: boolean;
  @ApiProperty({ type: [DiscrepancyLineDto] }) lines!: DiscrepancyLineDto[];
  @ApiProperty({ type: [ReceiptDiscrepancyResponseDto] })
  items!: ReceiptDiscrepancyResponseDto[];
}
