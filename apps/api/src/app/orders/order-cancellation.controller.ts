import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  CancelOrderDto,
  CancellationView,
  OrderCancellationService,
} from '@orca/dispatch';
import {
  CurrentUser,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';

import {
  ApiAcceptedEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('Order cancellation')
@ApiBearerAuth()
@Controller('v1/orders')
export class OrderCancellationController {
  constructor(private readonly cancellation: OrderCancellationService) {}
  @Post(':id/cancel')
  @HttpCode(202)
  @RequireOrcaAction('order_cancel.create')
  @ApiOperation({
    summary:
      'UC-50/101: durable whole-order cancellation before handover; stock remains unavailable until physical putback',
  })
  @ApiAcceptedEnvelope(
    CancellationView,
    'Pending until every carrier cancellation is verified',
  )
  request(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: CancelOrderDto,
  ) {
    return this.cancellation.request(
      orcaDatabaseContext(actor, 'order_cancel.create'),
      id,
      input,
    );
  }
  @Get(':id/cancellation')
  @RequireOrcaAction('order_cancel.read')
  @ApiOperation({
    summary:
      'Read cancellation processing or carrier exception; no inventory restoration is implied',
  })
  @ApiOkEnvelope(CancellationView)
  status(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.cancellation.status(
      orcaDatabaseContext(actor, 'order_cancel.read'),
      id,
    );
  }
}
