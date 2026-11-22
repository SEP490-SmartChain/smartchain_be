import { ApiProperty } from '@nestjs/swagger';
import { AutoReceiptStockResponseDto } from './receipt-stock-response.dto';
export class ReceiptReviewResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty({ enum: ['APPROVE', 'RETURN'] }) decision!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ type: [String] }) inspectionIds!: string[];
  @ApiProperty({ type: [String] }) discrepancyIds!: string[];
  @ApiProperty() receiptVersion!: number;
  @ApiProperty() receivingRound!: number;
  @ApiProperty({ format: 'date-time' }) reviewedAt!: Date;
  @ApiProperty({
    enum: ['PENDING'],
    description:
      'Durable intent; delivery integration has not confirmed notification',
  })
  notificationState!: string;
}
export class ReviewInspectionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() acceptedQty!: number;
  @ApiProperty() quarantinedQty!: number;
  @ApiProperty() rejectedQty!: number;
  @ApiProperty() reasonCode!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ type: [String] }) photoIds!: string[];
}
export class ReviewRecordDto {
  @ApiProperty({ format: 'uuid' }) receivingRecordId!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty() receivedQty!: number;
  @ApiProperty({ enum: ['PENDING', 'REVIEW_REQUIRED', 'APPROVED'] })
  qcState!: string;
  @ApiProperty({ type: ReviewInspectionDto, nullable: true })
  inspection!: ReviewInspectionDto | null;
}
export class ReceiptReviewBlockerDto {
  @ApiProperty({
    enum: [
      'RECEIPT_NOT_OPEN',
      'EVIDENCE_REQUIRED',
      'COUNT_REQUIRED',
      'INSPECTION_REQUIRED',
      'DISCREPANCY_REPORT_REQUIRED',
    ],
  })
  code!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) inboundLineId!:
    | string
    | null;
  @ApiProperty({ format: 'uuid', nullable: true }) receivingRecordId!:
    | string
    | null;
}
export class ReceiptReviewStateDto {
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty({ format: 'uuid' }) asnId!: string;
  @ApiProperty() asnStatus!: string;
  @ApiProperty() status!: string;
  @ApiProperty() receiptVersion!: number;
  @ApiProperty() receivingRound!: number;
  @ApiProperty() ready!: boolean;
  @ApiProperty() canApprove!: boolean;
  @ApiProperty() hasVerifiedVideo!: boolean;
  @ApiProperty() unreportedDiscrepancies!: number;
  @ApiProperty({
    type: () => [ReceiptReviewBlockerDto],
    description:
      'Operational prerequisites only; no seller declarations. POST rechecks live photos, lot eligibility and evidence versions.',
  })
  blockers!: ReceiptReviewBlockerDto[];
  @ApiProperty({ type: [String] }) inspectionIds!: string[];
  @ApiProperty({ type: [String] }) discrepancyIds!: string[];
  @ApiProperty({ type: [ReviewRecordDto] }) records!: ReviewRecordDto[];
  @ApiProperty({ type: [ReceiptReviewResponseDto] })
  items!: ReceiptReviewResponseDto[];
}
export class ReceiptFinalizationResponseDto extends ReceiptReviewResponseDto {
  @ApiProperty({
    type: AutoReceiptStockResponseDto,
    description:
      'Automatic recognition into staging bins after finalization; pending records need a manual location',
  })
  stock!: AutoReceiptStockResponseDto;
}
