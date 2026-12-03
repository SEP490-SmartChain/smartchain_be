import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';

import {
  CashWithdrawalDecisionDto,
  CashWithdrawalPageQueryDto,
  CashWithdrawalQueueDto,
  CashWithdrawalService,
  CashWithdrawalTransferDto,
  CashWithdrawalViewDto,
  CashWithdrawalWorkspaceDto,
  InvoiceTargetQueryDto,
  PayoutAccountDetailQueryDto,
  PayoutAccountDecisionDto,
  PayoutAccountViewDto,
  RegisterPayoutAccountDto,
  RequestCashWithdrawalDto,
} from '@orca/billing';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  type AuthPrincipal,
} from '@orca/iam';

import {
  ApiCreatedEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import { BankEvidenceResponseDto } from './commercial-response.dto';

@Controller('v1/billing/cash-withdrawals')
@ApiTags('cash-withdrawals')
@ApiBearerAuth()
export class CashWithdrawalController {
  constructor(private readonly withdrawals: CashWithdrawalService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @RequireRoles('SELLER_OWNER')
  @RequireOrcaAction('finance.read')
  @ApiOkEnvelope(CashWithdrawalWorkspaceDto)
  workspace(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: CashWithdrawalPageQueryDto,
  ) {
    return this.withdrawals.workspace(actor, query.cursor);
  }

  @Get('queue')
  @Header('Cache-Control', 'private, no-store')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.read')
  @ApiOkEnvelope(CashWithdrawalQueueDto)
  queue(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: CashWithdrawalPageQueryDto,
  ) {
    return this.withdrawals.queue(actor, query.cursor);
  }

  @Get('accounts/:id')
  @Header('Cache-Control', 'private, no-store')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.read')
  @ApiOkEnvelope(PayoutAccountViewDto)
  account(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PayoutAccountDetailQueryDto,
  ) {
    return this.withdrawals.account(
      actor,
      id,
      query.tenantId,
      query.withdrawalId,
    );
  }

  @Post('accounts')
  @RequireRoles('SELLER_OWNER')
  @RequireOrcaAction('cash_withdrawal.create')
  @ApiCreatedEnvelope(PayoutAccountViewDto)
  register(
    @CurrentUser() actor: AuthPrincipal,
    @Body() command: RegisterPayoutAccountDto,
  ) {
    return this.withdrawals.register(actor, command);
  }

  @Post('accounts/:id/decision')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @ApiCreatedEnvelope(PayoutAccountViewDto)
  decideAccount(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: PayoutAccountDecisionDto,
  ) {
    return this.withdrawals.decideAccount(actor, id, query.tenantId, command);
  }

  @Post()
  @RequireRoles('SELLER_OWNER')
  @RequireOrcaAction('cash_withdrawal.create')
  @ApiCreatedEnvelope(CashWithdrawalViewDto)
  request(
    @CurrentUser() actor: AuthPrincipal,
    @Body() command: RequestCashWithdrawalDto,
  ) {
    return this.withdrawals.request(actor, command);
  }

  @Post(':id/decision')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @ApiCreatedEnvelope(CashWithdrawalViewDto)
  decide(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: CashWithdrawalDecisionDto,
  ) {
    return this.withdrawals.decide(actor, id, query.tenantId, command);
  }

  @Post(':id/evidence')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 0 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiCreatedEnvelope(BankEvidenceResponseDto)
  evidence(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
    @UploadedFile() file: { buffer: Uint8Array } | undefined,
  ) {
    return this.withdrawals.evidence(
      actor,
      id,
      query.tenantId,
      file?.buffer ?? new Uint8Array(),
    );
  }

  @Post(':id/transfer')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @ApiCreatedEnvelope(CashWithdrawalViewDto)
  transfer(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: CashWithdrawalTransferDto,
  ) {
    return this.withdrawals.record(actor, id, query.tenantId, command);
  }
}
