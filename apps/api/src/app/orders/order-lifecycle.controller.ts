import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  OrderLifecycleService,
  OrderCorrectionDto,
  OrderTransitionView,
  OrderVersionDto,
} from '@orca/orders';
import { ApiOkEnvelope } from '../common/openapi/api-envelope.decorator';

@ApiTags('Seller order lifecycle')
@ApiBearerAuth()
@Controller('v1/orders')
@RequireRoles('SELLER_OWNER')
export class OrderLifecycleController {
  constructor(private readonly lifecycle: OrderLifecycleService) {}
  @Patch(':id/correction')
  @RequireOrcaAction('orders.update')
  @ApiOperation({
    summary: 'SS-1208: correct the recipient of a validation-failed order',
  })
  @ApiOkEnvelope(OrderTransitionView)
  correct(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: OrderCorrectionDto,
  ) {
    return this.lifecycle.transition(
      orcaDatabaseContext(actor, 'orders.update'),
      id,
      input.expectedVersion,
      'CORRECTION',
      input,
    );
  }

  @Post(':id/redispatch')
  @HttpCode(200)
  @RequireOrcaAction('orders.update')
  @ApiOperation({
    summary:
      'SS-1208: revalidate a corrected invalid order using the original order identity',
  })
  @ApiOkEnvelope(OrderTransitionView)
  redispatch(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: OrderVersionDto,
  ) {
    return this.lifecycle.transition(
      orcaDatabaseContext(actor, 'orders.update'),
      id,
      input.expectedVersion,
      'REDISPATCH',
    );
  }
}
