import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

import { PayoutTransferCommandDto } from './payout.dto';
import { InvoiceTargetQueryDto } from './invoice-query.dto';

export class CashWithdrawalPageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  cursor?: string;
}

export class PayoutAccountDetailQueryDto extends InvoiceTargetQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  withdrawalId?: string;
}

export class RegisterPayoutAccountDto {
  @ApiProperty() @IsUUID('4') operationKey!: string;
  @ApiProperty() @IsString() @MaxLength(100) bankName!: string;
  @ApiProperty() @IsString() @MaxLength(150) accountHolder!: string;
  @ApiProperty() @Matches(/^\d{6,34}$/) accountNumber!: string;
}

export class PayoutAccountDecisionDto {
  @ApiProperty({ enum: ['VERIFY', 'REJECT'] })
  @IsIn(['VERIFY', 'REJECT'])
  decision!: 'VERIFY' | 'REJECT';
}

export class RequestCashWithdrawalDto {
  @ApiProperty() @IsUUID('4') operationKey!: string;
  @ApiProperty() @IsUUID('4') bankAccountId!: string;
  @ApiProperty() @Matches(/^[1-9]\d{0,19}$/) amountVnd!: string;
}

export class CashWithdrawalDecisionDto {
  @ApiProperty({ enum: ['APPROVE', 'REJECT', 'FAIL'] })
  @IsIn(['APPROVE', 'REJECT', 'FAIL'])
  decision!: 'APPROVE' | 'REJECT' | 'FAIL';
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class CashWithdrawalTransferDto extends PickType(
  PayoutTransferCommandDto,
  ['bankReference', 'transferredAt', 'evidenceKey'],
) {}

export class PayoutAccountViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty() bankName!: string;
  @ApiProperty() accountHolder!: string;
  @ApiProperty() accountLast4!: string;
  @ApiProperty() status!: string;
  @ApiProperty() createdAt!: string;
  @ApiPropertyOptional() accountNumber?: string;
}

export class CashWithdrawalViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty() bankAccountId!: string;
  @ApiProperty() bankName!: string;
  @ApiProperty() accountHolder!: string;
  @ApiProperty() accountLast4!: string;
  @ApiProperty() amountVnd!: string;
  @ApiProperty() status!: string;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ type: String, nullable: true }) approvedAt!: string | null;
  @ApiProperty() canRecordTransfer!: boolean;
  @ApiProperty({ type: String, nullable: true }) transferredAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) bankReference!: string | null;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
}

export class CashWithdrawalQueueDto {
  @ApiProperty({ type: [PayoutAccountViewDto] })
  accounts!: PayoutAccountViewDto[];
  @ApiProperty({ type: [CashWithdrawalViewDto] })
  requests!: CashWithdrawalViewDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}

export class CashWithdrawalWorkspaceDto extends CashWithdrawalQueueDto {
  @ApiProperty() availableVnd!: string;
  @ApiProperty() heldVnd!: string;
}
