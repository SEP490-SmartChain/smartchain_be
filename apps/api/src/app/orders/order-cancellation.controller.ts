import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  CancelOrderDto,
  CancellationView,
  CancellationCandidatesQueryDto,
  CancellationCandidatesView,
  OrderCancellationService,
} from '@orca/dispatch';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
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
  @Get('operations/cancellation-candidates')
  @RequireRoles('OPS_DISPATCHER')
  @RequireOrcaAction('order_cancel.read')
  @ApiOperation({
    summary:
      'UC-50: cancellable orders within all live Ops warehouse assignments',
  })
  @ApiOkEnvelope(CancellationCandidatesView)
  candidates(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: CancellationCandidatesQueryDto,
  ) {
    return this.cancellation.candidates(
      orcaDatabaseContext(actor, 'order_cancel.read'),
      query,
    );
  }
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
