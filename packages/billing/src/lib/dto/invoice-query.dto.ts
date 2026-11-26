import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class InvoiceTargetQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  tenantId?: string;
}

export class InvoiceQueryDto extends InvoiceTargetQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  cursor?: string;
  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
  @ApiPropertyOptional({ example: '2026-10' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;
  @ApiPropertyOptional({
    enum: ['ONBOARDING', 'PLAN', 'SERVICE', 'ADJUSTMENT'],
  })
  @IsOptional()
  @IsIn(['ONBOARDING', 'PLAN', 'SERVICE', 'ADJUSTMENT'])
  documentType?: 'ONBOARDING' | 'PLAN' | 'SERVICE' | 'ADJUSTMENT';
}

export class InvoiceSummaryDto {
  @ApiProperty() id!: string;
  @ApiProperty() contractId!: string;
  @ApiProperty() invoiceNo!: string;
  @ApiProperty() documentType!: string;
  @ApiProperty() invoiceKind!: string;
  @ApiProperty() documentStatus!: string;
  @ApiProperty() periodKey!: string;
  @ApiProperty({ nullable: true, type: String }) issuedAt!: string | null;
  @ApiProperty() dueOn!: string;
  @ApiProperty() totalVnd!: string;
  @ApiProperty() paidVnd!: string;
  @ApiProperty() outstandingVnd!: string;
  @ApiProperty({ enum: ['UNPAID', 'PARTIAL', 'PAID', 'EXPIRED', 'LEDGER'] })
  paymentStatus!: 'UNPAID' | 'PARTIAL' | 'PAID' | 'EXPIRED' | 'LEDGER';
  @ApiProperty() paymentRequired!: boolean;
}

export class InvoiceLineViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() lineNo!: number;
  @ApiProperty() description!: string;
  @ApiProperty() quantity!: string;
  @ApiProperty() unit!: string;
  @ApiProperty() unitPriceVnd!: string;
  @ApiProperty() amountVnd!: string;
  @ApiProperty({ nullable: true, type: String }) billableEventId!:
    | string
    | null;
  @ApiProperty({ nullable: true, type: String }) ledgerEntryId!: string | null;
  @ApiProperty({ nullable: true, type: String }) feeType!: string | null;
  @ApiProperty({ nullable: true, type: String }) refType!: string | null;
  @ApiProperty({ nullable: true, type: String }) refId!: string | null;
  @ApiProperty({ nullable: true, type: String }) eventAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) tariffVersionRef!:
    | string
    | null;
}

export class InvoiceBankTransferDto {
  @ApiProperty() bankCode!: string;
  @ApiProperty({ description: 'NAPAS receiving bank BIN' }) bankBin!: string;
  @ApiProperty() accountNumber!: string;
  @ApiPropertyOptional() accountName?: string;
  @ApiProperty({
    description: 'Exact transfer content for SePay invoice matching',
  })
  content!: string;
  @ApiProperty({
    description: 'Locally encoded VietQR payload; no provider token or secret',
  })
  qrPayload!: string;
}

export class InvoicePaymentInstructionsDto {
  @ApiProperty() invoiceId!: string;
  @ApiProperty() reference!: string;
  @ApiProperty() amountVnd!: string;
  @ApiProperty() dueOn!: string;
  @ApiProperty({ enum: ['VERIFIED_BANK_TRANSFER'] })
  method!: 'VERIFIED_BANK_TRANSFER';
  @ApiProperty() verificationRequired!: boolean;
  @ApiPropertyOptional({ type: InvoiceBankTransferDto })
  bankTransfer?: InvoiceBankTransferDto;
}

export class CloseBillingPeriodDto {
  @ApiProperty({ example: '2026-10' })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month!: string;
}

export class ClosedBillingPeriodDto {
  @ApiProperty({ type: [String] }) invoiceIds!: string[];
}

/** What Chot ky would issue for one seller month; computed without writing anything. */
export interface ClosePeriodPreviewDto {
  month: string;
  alreadyClosed: boolean;
  billableEventCount: number;
  billableTotalVnd: string;
  adjustmentCount: number;
  adjustmentTotalVnd: string;
  hasMore: boolean;
}
