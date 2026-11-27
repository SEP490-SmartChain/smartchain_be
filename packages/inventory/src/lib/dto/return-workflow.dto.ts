import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsIn,
  IsDefined,
  IsOptional,
  IsInt,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import {
  WorkflowCommandDto,
  WorkflowEvidenceDto,
} from './inventory-workflow.dto';

export class ReturnRequestLineDto {
  @ApiProperty() @IsUUID('4') fulfillmentItemLotId!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1000000) qty!: number;
}
export class ReturnPickupDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(160) name!: string;
  @ApiProperty() @IsString() @MinLength(8) @MaxLength(30) phone!: string;
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(500) address!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(20) provinceCode!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(20) wardCode!: string;
}
export class ReturnRequestDto {
  @ApiProperty() @IsUUID('4') operationId!: string;
  @ApiProperty() @IsUUID('4') fulfillmentOrderId!: string;
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
  @ApiProperty({ type: [ReturnRequestLineDto] })
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ReturnRequestLineDto)
  lines!: ReturnRequestLineDto[];
  @ApiProperty({ type: ReturnPickupDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => ReturnPickupDto)
  pickup!: ReturnPickupDto;
}
export class ReverseParcelDto {
  @ApiProperty() @IsInt() @Min(1) @Max(50000) weightG!: number;
  @ApiProperty() @IsInt() @Min(1) @Max(200) lengthCm!: number;
  @ApiProperty() @IsInt() @Min(1) @Max(200) widthCm!: number;
  @ApiProperty() @IsInt() @Min(1) @Max(200) heightCm!: number;
}
export class ReturnAuthorizeDto extends WorkflowCommandDto {
  @ApiProperty({ type: ReverseParcelDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => ReverseParcelDto)
  parcel!: ReverseParcelDto;
}
/** Seller withdraws an unreceived request; a booked reverse waybill blocks it. */
export class ReturnCancelDto extends WorkflowCommandDto {}
export class ReturnArrivalDto extends WorkflowCommandDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) parcelScan!: string;
}
export class ReturnInspectDto extends WorkflowCommandDto {
  @ApiProperty() @IsUUID('4') lineId!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1000000) receivedQty!: number;
  @ApiProperty({ enum: ['ACCEPTED', 'DAMAGED', 'UNKNOWN'] })
  @IsIn(['ACCEPTED', 'DAMAGED', 'UNKNOWN'])
  classification!: 'ACCEPTED' | 'DAMAGED' | 'UNKNOWN';
  @ApiProperty({ type: WorkflowEvidenceDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => WorkflowEvidenceDto)
  evidence!: WorkflowEvidenceDto;
}
export class ReturnReviewDto extends WorkflowCommandDto {
  @ApiProperty() @IsUUID('4') lineId!: string;
  @ApiProperty({ enum: ['APPROVE', 'CORRECT'] })
  @IsIn(['APPROVE', 'CORRECT'])
  decision!: 'APPROVE' | 'CORRECT';
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
}
export class ReturnStockDto extends WorkflowCommandDto {
  @ApiProperty() @IsUUID('4') lineId!: string;
  @ApiProperty() @IsUUID('4') toBinId!: string;
  @ApiProperty({ enum: ['SELLABLE', 'QUARANTINE'] })
  @IsIn(['SELLABLE', 'QUARANTINE'])
  destination!: 'SELLABLE' | 'QUARANTINE';
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(160) binScan!: string;
  /** Optional cross-check: seller SKU or packaging barcode of the return line's product. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  skuScan?: string;
  /** Optional cross-check: original lot code from the return line's provenance. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  lotScan?: string;
}
export class RecallLotDto extends WorkflowCommandDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
}

export class RecallNotifyDto extends WorkflowCommandDto {
  @ApiProperty({ required: false }) @IsOptional() @IsUUID('4') cursor?: string;
}
