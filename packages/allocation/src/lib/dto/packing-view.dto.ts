import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export type PackingDispatchHold =
  | 'SELLER_FREIGHT_REVIEW'
  | 'SELLER_COD_APPROVAL';

class ParcelQueueItemView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() status!: string;
  @ApiProperty() version!: number;
  @ApiProperty() sequenceNo!: number;
  @ApiProperty() orderCode!: string;
  @ApiPropertyOptional({
    enum: ['SELLER_FREIGHT_REVIEW', 'SELLER_COD_APPROVAL'],
    nullable: true,
  })
  dispatchHold?: PackingDispatchHold | null;
}
export class PackingQueueView {
  @ApiProperty({ type: [ParcelQueueItemView] }) items!: ParcelQueueItemView[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
class PackedItemView {
  @ApiProperty() id!: string;
  @ApiProperty() qty!: number;
  @ApiProperty() pickedQty!: number;
  @ApiProperty({ type: String, nullable: true }) sku!: string | null;
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
}
class PackedMeasurementView {
  @ApiProperty() id!: string;
  @ApiProperty() actualWeightG!: number;
  @ApiProperty() actualLengthCm!: string;
  @ApiProperty() actualWidthCm!: string;
  @ApiProperty() actualHeightCm!: string;
}
class ParcelWaybillView {
  @ApiProperty() id!: string;
  @ApiProperty({ type: String, nullable: true }) trackingNumber!: string | null;
  @ApiProperty() bookingState!: string;
  @ApiProperty({ type: String, nullable: true }) carrierAccountId!:
    | string
    | null;
}
export class PackingDetailView extends ParcelQueueItemView {
  @ApiProperty() recipientName!: string;
  @ApiProperty() recipientPhone!: string;
  @ApiProperty() recipientAddress!: string;
  @ApiProperty({ type: [PackedItemView] }) items!: PackedItemView[];
  @ApiProperty({ type: [PackedMeasurementView] })
  packing!: PackedMeasurementView[];
  @ApiProperty({ type: [ParcelWaybillView] }) shipments!: ParcelWaybillView[];
}
class ManifestWaybillView {
  @ApiProperty() id!: string;
  @ApiProperty({ type: String, nullable: true }) trackingNumber!: string | null;
}
class ManifestTrackedWaybillView extends ManifestWaybillView {
  @ApiProperty() status!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  pickedUpAt!: Date | null;
}
class HandoverWaybillView extends ManifestWaybillView {
  @ApiProperty({ type: String, nullable: true }) carrierAccountId!:
    | string
    | null;
  @ApiProperty() fulfillmentOrderId!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  carrierName?: string | null;
  @ApiPropertyOptional({ enum: ['PRODUCTION', 'SANDBOX'], nullable: true })
  accountEnvironment?: 'PRODUCTION' | 'SANDBOX' | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  orderCode?: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true })
  sequenceNo?: number | null;
}
class ManifestView {
  @ApiProperty() id!: string;
  @ApiProperty() manifestCode!: string;
  @ApiProperty() status!: string;
  @ApiProperty() parcelCount!: number;
  @ApiPropertyOptional() hasOtherSellerParcels?: boolean;
  @ApiProperty() carrierAccountId!: string;
  @ApiProperty({ type: String, nullable: true }) carrierAckRef!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  signedAt!: Date | null;
  @ApiProperty() hasHandoverPhoto!: boolean;
  @ApiProperty({ type: [ManifestTrackedWaybillView] })
  shipments!: ManifestTrackedWaybillView[];
}
export class HandoverOptionsView {
  @ApiProperty({ type: [HandoverWaybillView] })
  shipments!: HandoverWaybillView[];
  @ApiProperty({ type: [ManifestView] }) manifests!: ManifestView[];
  @ApiProperty({ type: String, nullable: true }) nextShipmentCursor!:
    | string
    | null;
  @ApiProperty({ type: String, nullable: true }) nextManifestCursor!:
    | string
    | null;
}
export class HandoverEvidenceUploadView {
  @ApiProperty() evidenceKey!: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) upload!: Record<
    string,
    unknown
  >;
}
export class HandoverEvidenceConfirmedView {
  @ApiProperty() evidenceKey!: string;
  @ApiProperty() verified!: boolean;
}
export class HandoverEvidenceDownloadView {
  @ApiProperty() downloadUrl!: string;
  @ApiProperty() expiresInSeconds!: number;
}
