import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
export class WorkflowResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty() status!: string;
}
export class WorkflowCountLineDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() sku!: string;
  @ApiPropertyOptional() lotCode?: string;
  @ApiPropertyOptional() binCode?: string;
  @ApiProperty({ nullable: true }) observedQty!: number | null;
  @ApiProperty() reviewStatus!: string;
  @ApiProperty() hasEvidence!: boolean;
  @ApiPropertyOptional({
    description: 'Manager only; omitted from Staff responses',
  })
  expectedQty?: number;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Manager only; omitted from Staff responses',
  })
  varianceQty?: number | null;
}
export class WorkflowCountDto extends WorkflowResultDto {
  @ApiProperty({ nullable: true }) reviewReason!: string | null;
  @ApiProperty({ type: [WorkflowCountLineDto] }) lines!: WorkflowCountLineDto[];
}
export class WorkflowDisposalDto extends WorkflowResultDto {
  @ApiProperty() qty!: number;
  @ApiProperty() executedQty!: number;
  @ApiProperty({ nullable: true }) reason!: string | null;
  @ApiProperty({ nullable: true }) reviewReason!: string | null;
  @ApiProperty({ enum: ['CONSENT', 'POLICY'] }) authorizationMode!: string;
  @ApiProperty({ nullable: true }) policyExceptionCode!: string | null;
  @ApiProperty({ nullable: true }) policyExpiresAt!: string | null;
  @ApiPropertyOptional() sku?: string;
  @ApiPropertyOptional() binCode?: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty() hasEvidence!: boolean;
}
export class WorkflowPutbackDto extends WorkflowResultDto {
  @ApiProperty() qty!: number;
  @ApiProperty() binCode!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty() sku!: string;
}
export class WorkflowCountPageDto {
  @ApiProperty({ type: [WorkflowCountDto] }) items!: WorkflowCountDto[];
  @ApiProperty({ nullable: true }) nextCursor!: string | null;
}
export class WorkflowDisposalPageDto {
  @ApiProperty({ type: [WorkflowDisposalDto] }) items!: WorkflowDisposalDto[];
  @ApiProperty({ nullable: true }) nextCursor!: string | null;
}
export class WorkflowPutbackPageDto {
  @ApiProperty({ type: [WorkflowPutbackDto] }) items!: WorkflowPutbackDto[];
  @ApiProperty({ nullable: true }) nextCursor!: string | null;
}
class PutbackSourceDto {
  @ApiProperty() id!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty() qty!: number;
}
class PutbackBinDto {
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: ['STORAGE', 'QUARANTINE'] }) zoneType!: string;
}
class PutbackStaffDto {
  @ApiProperty() id!: string;
  @ApiProperty() fullName!: string;
}
export class WorkflowPutbackOptionsDto {
  @ApiProperty({ type: [PutbackSourceDto] }) sources!: PutbackSourceDto[];
  @ApiProperty({ type: [PutbackBinDto] }) bins!: PutbackBinDto[];
  @ApiProperty({ type: [PutbackStaffDto] }) staff!: PutbackStaffDto[];
}
