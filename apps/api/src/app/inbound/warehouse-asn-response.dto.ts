import { ApiProperty } from '@nestjs/swagger';
import type { AsnSummary } from '@orca/inventory';

class WarehouseAsnLineResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() lineNo!: number;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() receivedQty!: number;
}

export class WarehouseAsnResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() asnCode!: string;
  @ApiProperty() status!: AsnSummary['status'];
  @ApiProperty() reinspectionRequired!: boolean;
  @ApiProperty({ nullable: true, format: 'date-time' }) arrivedAt!: Date | null;
  @ApiProperty({ nullable: true, format: 'date-time' })
  expectedArrivalAt!: Date | null;
  @ApiProperty({ type: [String] }) receiptIds!: string[];
  @ApiProperty() version!: number;
  @ApiProperty({ type: [WarehouseAsnLineResponseDto] })
  lines!: WarehouseAsnLineResponseDto[];
}

/** Blind receiving never exposes seller declarations through directory/detail reads. */
export function warehouseAsn(asn: AsnSummary): WarehouseAsnResponseDto {
  return {
    id: asn.id,
    warehouseId: asn.warehouseId,
    asnCode: asn.asnCode,
    status: asn.status,
    reinspectionRequired: asn.reinspectionRequired ?? false,
    arrivedAt: asn.arrivedAt,
    expectedArrivalAt: asn.expectedArrivalAt ?? null,
    version: asn.version,
    receiptIds: asn.receiptIds,
    lines: asn.lines.map(({ id, lineNo, sku, productName, receivedQty }) => ({
      id,
      lineNo,
      sku,
      productName,
      receivedQty,
    })),
  };
}
