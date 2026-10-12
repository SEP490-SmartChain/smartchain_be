import { ApiProperty } from '@nestjs/swagger';
export class PutawayTaskDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: ['OPEN', 'ASSIGNED', 'COMPLETED', 'CANCELLED'] })
  status!: string;
  @ApiProperty() qty!: number;
  @ApiProperty() confirmedQty!: number;
  @ApiProperty({ format: 'uuid', nullable: true }) assigneeId!: string | null;
  @ApiProperty() fromBinCode!: string;
  @ApiProperty() toBinCode!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() lotCode!: string;
}
export class PutawayListDto {
  @ApiProperty({ type: [PutawayTaskDto] }) items!: PutawayTaskDto[];
  @ApiProperty() moreTasks!: boolean;
  @ApiProperty({ nullable: true, format: 'uuid' }) nextCursor!: string | null;
}
export class PutawayResultDto {
  @ApiProperty({ format: 'uuid' }) taskId!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: ['ASSIGNED', 'COMPLETED'] }) status!: string;
  @ApiProperty() confirmedQty!: number;
  @ApiProperty({ format: 'uuid' }) assigneeId!: string;
}
export class PutawayStaffDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fullName!: string;
}
