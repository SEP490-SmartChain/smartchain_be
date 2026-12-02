import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

import { InvoiceBankTransferDto } from './invoice-query.dto';

export class CreateDebtPaymentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  operationKey!: string;
}

export class DebtPaymentLineDto {
  @ApiProperty({ format: 'uuid' }) lineId!: string;
  @ApiProperty({ enum: ['INVOICE', 'LEDGER'] }) kind!: 'INVOICE' | 'LEDGER';
  @ApiProperty() sourceType!: string;
  @ApiProperty() sourceId!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ description: 'Signed contribution to this bill, in VND' })
  amountVnd!: string;
  @ApiPropertyOptional() invoiceNo?: string;
  @ApiPropertyOptional() obligationId?: string;
  @ApiPropertyOptional() period?: string;
}

const debtPaymentStates = [
  'PENDING',
  'POSTED',
  'REVIEW',
  'SUPERSEDED',
  'CLEAR',
] as const;

export class DebtPaymentDto {
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) id!:
    | string
    | null;
  @ApiProperty({ enum: [...debtPaymentStates] })
  status!: (typeof debtPaymentStates)[number];
  @ApiProperty({ nullable: true, type: String }) reference!: string | null;
  @ApiProperty() amountVnd!: string;
  @ApiProperty() currentDebtVnd!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  createdAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) receiptId!:
    | string
    | null;
  @ApiProperty({ type: [DebtPaymentLineDto] }) lines!: DebtPaymentLineDto[];
  @ApiPropertyOptional({ type: InvoiceBankTransferDto })
  bankTransfer?: InvoiceBankTransferDto;
}

export class DebtPaymentMatchResultDto {
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty({ format: 'uuid' }) tenantId!: string;
  @ApiProperty({ format: 'uuid' }) debtPaymentId!: string;
  @ApiProperty() amountVnd!: string;
  @ApiProperty() unallocatedVnd!: string;
}
