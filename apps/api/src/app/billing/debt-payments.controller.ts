import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  CreateDebtPaymentDto,
  DebtPaymentDto,
  DebtPaymentService,
} from '@orca/billing';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  type AuthPrincipal,
} from '@orca/iam';

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('seller-debt-payments')
@ApiBearerAuth()
@Controller('v1/billing/ledger/debt-payments')
@RequireRoles('SELLER_OWNER')
@RequireOrcaAction('finance.read')
@ApiErrorEnvelope(
  403,
  'Seller Owner role and current financial access required',
)
export class DebtPaymentsController {
  constructor(private readonly payments: DebtPaymentService) {}

  @Post()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Request an itemized bank transfer for the full operating debt',
  })
  @ApiCreatedEnvelope(DebtPaymentDto)
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: CreateDebtPaymentDto,
  ) {
    return this.payments.create(actor, input.operationKey);
  }

  @Get('latest')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Reopen the latest bill or a debt transfer awaiting reconciliation',
  })
  @ApiOkEnvelope(DebtPaymentDto, {
    description: 'Returns null data before the first payment request.',
  })
  latest(@CurrentUser() actor: AuthPrincipal) {
    return this.payments.latest(actor);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkEnvelope(DebtPaymentDto)
  @ApiErrorEnvelope(404, 'Payment request is unavailable in this seller scope')
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.payments.get(actor, id);
  }
}
