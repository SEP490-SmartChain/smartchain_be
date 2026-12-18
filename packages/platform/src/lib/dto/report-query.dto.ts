import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ReportQueryDto {
  @ApiPropertyOptional({
    example: '2026-10-01',
    description: 'Inclusive Vietnam business date; maximum 92 days.',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;
  @ApiPropertyOptional({
    example: '2026-10-31',
    description: 'Inclusive Vietnam business date.',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  warehouseId?: string;
}
export class LogQueryDto extends ReportQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsMongoId() cursor?: string;
  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  actorId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  entityId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Matches(/^[A-Za-z0-9_.:-]+$/)
  action?: string;
  @ApiPropertyOptional({ enum: ['API', 'SCAN'] })
  @IsOptional()
  @IsIn(['API', 'SCAN'])
  kind?: 'API' | 'SCAN';
}
export class ReportMetricDto {
  @ApiProperty() key!: string;
  @ApiProperty({ nullable: true }) value!: string | null;
  @ApiProperty({ enum: ['count', 'VND', 'percent', 'hours', 'ms', 'seconds'] })
  unit!: 'count' | 'VND' | 'percent' | 'hours' | 'ms' | 'seconds';
  @ApiProperty() basis!: string;
  @ApiPropertyOptional() href?: string;
}
export class ReportGroupDto {
  @ApiProperty() key!: string;
  @ApiProperty() value!: string;
}
export class ReportEvidenceDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['DISPATCH', 'OUTBOX', 'WEBHOOK'] }) source!:
    | 'DISPATCH'
    | 'OUTBOX'
    | 'WEBHOOK';
  @ApiProperty() businessId!: string;
  @ApiProperty() state!: string;
  @ApiProperty() attempts!: number;
  @ApiProperty() at!: string;
  @ApiProperty({ nullable: true }) nextAttemptAt!: string | null;
}
export class ReportSectionDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['AVAILABLE', 'UNAVAILABLE', 'PARTIAL'] }) status!:
    | 'AVAILABLE'
    | 'UNAVAILABLE'
    | 'PARTIAL';
  @ApiProperty({ type: [ReportMetricDto] }) metrics!: ReportMetricDto[];
  @ApiPropertyOptional({ type: [ReportGroupDto] }) groups?: ReportGroupDto[];
  @ApiPropertyOptional({ type: [ReportGroupDto] }) series?: ReportGroupDto[];
  @ApiPropertyOptional({ type: [ReportEvidenceDto] })
  evidence?: ReportEvidenceDto[];
}
export class ReportViewDto {
  @ApiProperty() schemaVersion = 1;
  @ApiProperty() kind!: string;
  @ApiProperty() generatedAt!: string;
  @ApiProperty() from!: string;
  @ApiProperty() to!: string;
  @ApiProperty() timezone = 'Asia/Ho_Chi_Minh';
  @ApiProperty({ type: [ReportSectionDto] }) sections!: ReportSectionDto[];
  @ApiPropertyOptional({
    type: ReportSectionDto,
    description:
      'UC-150 only. Separate test-account results when no production bookings match. Never include these in production KPIs.',
  })
  sandboxPreview?: ReportSectionDto;
}
export class ReportWarehouseDto {
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
}
export class ReportOptionsDto {
  @ApiProperty({ type: [String] }) views!: string[];
  @ApiProperty({ type: [ReportWarehouseDto] })
  warehouses!: ReportWarehouseDto[];
  @ApiProperty() warehouseRequired!: boolean;
  @ApiProperty({
    type: [String],
    description:
      'Reports that require an explicit authorized warehouse, including multi-role actors.',
  })
  warehouseRequiredViews!: string[];
}
export class AuditChangeDto {
  @ApiProperty() field!: string;
  @ApiProperty({ nullable: true }) before!: string | null;
  @ApiProperty({ nullable: true }) after!: string | null;
}
export class AuditLogEntryDto {
  @ApiProperty() id!: string;
  @ApiProperty() at!: string;
  @ApiProperty({ nullable: true }) actorId!: string | null;
  @ApiProperty() action!: string;
  @ApiProperty() entityType!: string;
  @ApiProperty() entityId!: string;
  @ApiProperty({ type: [AuditChangeDto] }) changes!: AuditChangeDto[];
  @ApiProperty({ nullable: true }) correlationId!: string | null;
}
export class TechnicalLogEntryDto {
  @ApiProperty() id!: string;
  @ApiProperty() createdAt!: string;
  @ApiProperty() actorId!: string;
  @ApiProperty() ownerScope!: string;
  @ApiProperty({ nullable: true }) tenantId!: string | null;
  @ApiProperty({ nullable: true }) warehouseId!: string | null;
  @ApiProperty() kind!: string;
  @ApiProperty() route!: string;
  @ApiProperty() method!: string;
  @ApiProperty() outcome!: string;
  @ApiProperty() statusCode!: number;
  @ApiProperty() durationMs!: number;
  @ApiProperty() correlationId!: string;
}
