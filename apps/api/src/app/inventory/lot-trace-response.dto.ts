import { ApiProperty } from '@nestjs/swagger';

import type { LotRecallService, LotTraceService } from '@orca/inventory';

/**
 * Trace/recall response models for OpenAPI only; the runtime envelope is built
 * by the global interceptor/filter. Every view type below is derived from the
 * public inventory service projection (C02 wire lock), so the compiler fails
 * when a required field, enum or nested array drifts from the real source.
 */
type TracePageView = Awaited<ReturnType<LotTraceService['trace']>>;
type TraceRowView = TracePageView['items'][number];
type TracePickView = TraceRowView['picks'][number];
type TraceShipmentView = TraceRowView['shipments'][number];
type AffectedPageView = Awaited<ReturnType<LotTraceService['affected']>>;
type AffectedRowView = AffectedPageView['items'][number];
type RecallResultView = Awaited<ReturnType<LotRecallService['recall']>>;
type RecallNoticeResultView = Awaited<ReturnType<LotTraceService['notify']>>;

/** Source enum order; lot-trace-contract.spec.ts locks exhaustiveness. */
const LOT_STATUS_VALUES: TraceRowView['lotStatus'][] = [
  'SELLABLE',
  'QUARANTINE',
  'NEAR_EXPIRY',
  'NEAR_EXPIRY_LOCKED',
  'EXPIRED',
  'RECALLED',
];

/** Source enum order; lot-trace-contract.spec.ts locks exhaustiveness. */
const FULFILLMENT_ORDER_STATUS_VALUES: TraceRowView['status'][] = [
  'CANCELLED',
  'CREATED',
  'STOCK_RESERVED',
  'RATED',
  'DISPATCHED',
  'ALLOCATION_FAILED',
  'DISPATCH_FAILED',
  'PICK_ASSIGNED',
  'PICKING',
  'PICKED',
  'PACKED',
  'PACKED_AWAITING_LABEL',
  'LABEL_VERIFYING',
  'LABEL_CREATED',
  'HANDED_OVER',
  'RETURN_PENDING',
];

export class LotTracePickDto implements TracePickView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ minimum: 1 }) qty!: number;
  @ApiProperty({ format: 'date-time' }) pickedAt!: string;
  @ApiProperty({ format: 'uuid' }) pickerId!: string;
}

export class LotTraceShipmentDto implements TraceShipmentView {
  @ApiProperty({ format: 'date-time', nullable: true })
  deliveredAt!: string | null;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({
    description: 'Carrier-standard shipment status code, kept verbatim',
  })
  status!: string;
  @ApiProperty({ nullable: true }) trackingNumber!: string | null;
}

export class LotTraceRowDto implements TraceRowView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) lotId!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty({ enum: LOT_STATUS_VALUES })
  lotStatus!: TraceRowView['lotStatus'];
  @ApiProperty({ minimum: 1 }) lotVersion!: number;
  @ApiProperty() sku!: string;
  @ApiProperty() binCode!: string;
  @ApiProperty({ minimum: 0 }) allocatedQty!: number;
  @ApiProperty({ minimum: 0 }) pickedQty!: number;
  @ApiProperty({ minimum: 0 }) returnedQty!: number;
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ enum: FULFILLMENT_ORDER_STATUS_VALUES })
  status!: TraceRowView['status'];
  @ApiProperty({ type: [LotTracePickDto] }) picks!: LotTracePickDto[];
  @ApiProperty({ type: [LotTraceShipmentDto] })
  shipments!: LotTraceShipmentDto[];
}

export class LotTracePageDto implements TracePageView {
  @ApiProperty({ type: [LotTraceRowDto] }) items!: LotTraceRowDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Opaque item id cursor for the next page; null at the end',
  })
  nextCursor!: string | null;
}

export class AffectedTraceRowDto implements AffectedRowView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({
    format: 'uuid',
    description: 'Fulfillment-order reference, not the shipment id',
  })
  parcelId!: string;
  @ApiProperty({
    description: 'Server-masked recipient name (first character plus ***)',
  })
  name!: string;
  @ApiProperty({
    description: 'Server-masked recipient phone (last three digits kept)',
  })
  phone!: string;
  @ApiProperty({ minimum: 0 }) qty!: number;
}

export class AffectedTracePageDto implements AffectedPageView {
  @ApiProperty({ type: [AffectedTraceRowDto] })
  items!: AffectedTraceRowDto[];
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Opaque item id cursor for the next page; null at the end',
  })
  nextCursor!: string | null;
}

export class RecallResultDto implements RecallResultView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ minimum: 1 }) version!: number;
  @ApiProperty({ description: 'Always RECALLED for a completed recall' })
  status!: string;
  @ApiProperty({ minimum: 0 }) releasedQty!: number;
  @ApiProperty({ minimum: 0 }) reallocatedQty!: number;
  @ApiProperty({ minimum: 0 }) recoveryCount!: number;
}

export class RecallNoticeResultDto implements RecallNoticeResultView {
  @ApiProperty({ minimum: 0 }) queued!: number;
  @ApiProperty({ minimum: 0 }) examined!: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Parcel-id cursor for the next notification page',
  })
  nextCursor!: string | null;
}
