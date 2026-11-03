import { ApiProperty } from '@nestjs/swagger';
export class ReceiptInspectionResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) receivingRecordId!: string;
  @ApiProperty({ minimum: 1 }) inspectionVersion!: number;
  @ApiProperty({ minimum: 2 }) receiptVersion!: number;
  @ApiProperty() acceptedQty!: number;
  @ApiProperty() quarantinedQty!: number;
  @ApiProperty() rejectedQty!: number;
  @ApiProperty({ enum: ['NONE', 'DAMAGED', 'SHORT_SHELF_LIFE', 'OTHER'] })
  reasonCode!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ type: [String] }) photoIds!: string[];
  @ApiProperty({ format: 'date-time' }) inspectedAt!: Date;
  @ApiProperty({ enum: ['PROPOSED', 'APPROVED', 'REJECTED'] }) status!: string;
}
export class ReceiptInspectionStateDto {
  @ApiProperty({ format: 'uuid' }) receivingRecordId!: string;
  @ApiProperty() receivedQty!: number;
  @ApiProperty() receiptVersion!: number;
  @ApiProperty({ enum: ['PENDING', 'REVIEW_REQUIRED', 'APPROVED'] })
  qcState!: string;
  @ApiProperty({ enum: ['APPROVE', 'RETURN'], nullable: true })
  lastDecision!: string | null;
  @ApiProperty({ type: [ReceiptInspectionResponseDto] })
  items!: ReceiptInspectionResponseDto[];
}
