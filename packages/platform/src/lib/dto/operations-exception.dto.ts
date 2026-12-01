import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type { OperationalExceptionStatus } from '@prisma/client';

export class ExceptionQueryDto {
  @ApiPropertyOptional({ enum: ['OPEN', 'ASSIGNED', 'RESOLVED'] })
  @IsOptional()
  @IsIn(['OPEN', 'ASSIGNED', 'RESOLVED'])
  status?: OperationalExceptionStatus;
  @ApiPropertyOptional({
    enum: ['ORDER', 'DISPATCH', 'PICK_WAVE', 'QUEUE', 'OTHER'],
  })
  @IsOptional()
  @IsIn(['ORDER', 'DISPATCH', 'PICK_WAVE', 'QUEUE', 'OTHER'])
  type?: 'ORDER' | 'DISPATCH' | 'PICK_WAVE' | 'QUEUE' | 'OTHER';
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  warehouseId?: string;
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Exclusive ID cursor; page size is bounded at 50.',
  })
  @IsOptional()
  // The cursor can be a digest stored in a PostgreSQL UUID column.
  @IsUUID('loose')
  afterId?: string;
}
export class ExceptionCommandDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Stable client operation reference; reuse unchanged when response is uncertain.',
  })
  @IsUUID('4')
  operationId!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty({ enum: ['NOTE', 'ASSIGN', 'RESOLVE', 'RETRY'] })
  @IsIn(['NOTE', 'ASSIGN', 'RESOLVE', 'RETRY'])
  kind!: 'NOTE' | 'ASSIGN' | 'RESOLVE' | 'RETRY';
  @ApiProperty({ maxLength: 2000 })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  note!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('4')
  assignedToPlatformUserId?: string | null;
}
export class ExceptionOptionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}
export class ExceptionCorrectionDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationId!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedOrderVersion!: number;
  @ApiProperty({ maxLength: 2000 })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  note!: string;
  @ApiProperty({ maxLength: 500 })
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  recipientAddress!: string;
  @ApiProperty({ maxLength: 20 })
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  toProvinceCode!: string;
  @ApiProperty({ maxLength: 20 })
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  toWardCode!: string;
}
export class ExceptionCorrectionLocationDto {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['PROVINCE', 'WARD'] }) type!: string;
  @ApiProperty({ nullable: true }) parentCode!: string | null;
}
export class ExceptionCorrectionSourceDto {
  @ApiProperty() exceptionVersion!: number;
  @ApiProperty() orderVersion!: number;
  @ApiProperty() recipientAddress!: string;
  @ApiProperty() toProvinceCode!: string;
  @ApiProperty() toWardCode!: string;
  @ApiProperty({ type: [ExceptionCorrectionLocationDto] })
  locations!: ExceptionCorrectionLocationDto[];
}
export class ExceptionEntryDto {
  @ApiProperty() reference!: string;
  @ApiProperty({ nullable: true }) sellerName!: string | null;
  @ApiProperty({ nullable: true }) sourceStatus!: string | null;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, format: 'uuid' }) warehouseId!: string | null;
  @ApiProperty({ enum: ['ORDER', 'DISPATCH', 'PICK_WAVE', 'QUEUE', 'OTHER'] })
  type!: string;
  @ApiProperty() reasonCode!: string;
  @ApiProperty({ enum: ['OPEN', 'ASSIGNED', 'RESOLVED'] }) status!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ nullable: true, format: 'uuid' }) assignedToPlatformUserId!:
    | string
    | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}
export class ExceptionOperationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) operationId!: string;
  @ApiProperty({ format: 'uuid' }) actorId!: string;
  @ApiProperty({ enum: ['NOTE', 'ASSIGN', 'RESOLVE', 'RETRY', 'CORRECT'] })
  kind!: string;
  @ApiProperty() note!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}
export class ExceptionDetailDto extends ExceptionEntryDto {
  @ApiProperty() canCorrect!: boolean;
  @ApiProperty({
    type: [ExceptionOperationDto],
    description: 'Latest 50 immutable operations, newest first.',
  })
  operations!: ExceptionOperationDto[];
  @ApiProperty({ type: [ExceptionOptionDto] }) assignees!: ExceptionOptionDto[];
  @ApiProperty({ nullable: true }) resolutionRef!: string | null;
  @ApiProperty() canRetry!: boolean;
  @ApiProperty() canResolve!: boolean;
}
export class ExceptionCollectionDto {
  @ApiProperty({ enum: ['NOT_READY', 'AVAILABLE', 'UNAVAILABLE', 'PARTIAL'] })
  status!: string;
  @ApiProperty() queuesScanned!: number;
  @ApiProperty({ nullable: true, format: 'date-time' }) checkedAt!:
    | string
    | null;
  @ApiProperty({ nullable: true, format: 'date-time' }) lastSuccessAt!:
    | string
    | null;
}
export class ExceptionListDto {
  @ApiProperty({ type: [ExceptionEntryDto] }) items!: ExceptionEntryDto[];
  @ApiProperty({ type: [ExceptionOptionDto] })
  warehouses!: ExceptionOptionDto[];
  @ApiProperty({ nullable: true, format: 'uuid' }) nextCursor!: string | null;
  @ApiProperty({ type: ExceptionCollectionDto })
  collection!: ExceptionCollectionDto;
}
export class ExceptionCommandResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) operationId!: string;
  @ApiProperty({ enum: ['OPEN', 'ASSIGNED', 'RESOLVED'] }) status!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: ['RECORDED', 'QUEUED'] }) outcome!: string;
}
