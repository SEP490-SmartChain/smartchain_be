import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

import { InvoiceTargetQueryDto } from './invoice-query.dto';

export class LedgerQueryDto extends InvoiceTargetQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  // Cursor is an immutable stored PostgreSQL UUID, including legacy hash IDs.
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  cursor?: string;
  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
  @ApiPropertyOptional({ enum: ['OPERATING', 'DEPOSIT'] })
  @IsOptional()
  @IsIn(['OPERATING', 'DEPOSIT'])
  accountKind?: 'OPERATING' | 'DEPOSIT';
}

export class LedgerEntryViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() accountKind!: string;
  @ApiProperty() entryType!: string;
  @ApiProperty() amountVnd!: string;
  @ApiProperty() sourceType!: string;
  @ApiProperty() sourceId!: string;
  @ApiProperty() componentKey!: string;
  @ApiProperty({ nullable: true, type: String }) feeType!: string | null;
  @ApiProperty({ nullable: true, enum: ['SALES', 'WITHDRAWAL'] }) orderKind!:
    | 'SALES'
    | 'WITHDRAWAL'
    | null;
  @ApiProperty() effectiveAt!: string;
  @ApiProperty() postedAt!: string;
  @ApiProperty({ nullable: true, type: String }) reversesEntryId!:
    | string
    | null;
}

export class LedgerSummaryDto {
  @ApiProperty() tenantId!: string;
  @ApiProperty() operatingBalanceVnd!: string;
  @ApiProperty() depositBalanceVnd!: string;
  @ApiProperty() debtVnd!: string;
  @ApiProperty() creditLimitVnd!: string;
  @ApiProperty() debtDueDays!: number;
  @ApiProperty({ nullable: true, type: String }) oldestUnpaidAt!: string | null;
  @ApiProperty() isOverLimit!: boolean;
  @ApiProperty() isOverdue!: boolean;
  @ApiProperty() isDebtBlocked!: boolean;
}
