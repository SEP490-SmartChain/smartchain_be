import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { WebhookDeliveryStatus } from '@prisma/client';

import { ReportQueryDto } from './report-query.dto';

export const DELIVERY_STATUSES = [
  'PENDING',
  'DELIVERED',
  'FAILED',
  'EXHAUSTED',
] as const;
export class WebhookReportQueryDto extends ReportQueryDto {
  @ApiPropertyOptional({ enum: DELIVERY_STATUSES })
  @IsOptional()
  @IsIn(DELIVERY_STATUSES)
  status?: WebhookDeliveryStatus;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  cursor?: string;
  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;
}
export class WebhookDeliveryEntryDto {
  @ApiProperty() id!: string;
  @ApiProperty() eventId!: string;
  @ApiProperty() endpointId!: string;
  @ApiProperty({ enum: DELIVERY_STATUSES }) status!: WebhookDeliveryStatus;
  @ApiProperty() attempts!: number;
  @ApiProperty({ nullable: true }) responseCode!: number | null;
  @ApiProperty({ nullable: true }) nextAttemptAt!: string | null;
  @ApiProperty() createdAt!: string;
}
export class WebhookDeliverySummaryDto {
  @ApiProperty() from!: string;
  @ApiProperty() to!: string;
  @ApiProperty() total!: string;
  @ApiProperty({ additionalProperties: { type: 'string' } }) counts!: Record<
    string,
    string
  >;
}
