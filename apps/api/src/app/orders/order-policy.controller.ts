import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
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
  OrderPolicyService,
  OrderPolicyDto,
  OrderPolicyView,
  OrderPolicyTransitionView,
  ConfirmOrderHoldDto,
  SellerDispatchPolicyDto,
  SellerDispatchPolicyView,
} from '@orca/orders';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('Seller order lifecycle')
@ApiBearerAuth()
@Controller('v1/orders')
@RequireRoles('SELLER_OWNER')
export class OrderPolicyController {
  constructor(private readonly lifecycle: OrderPolicyService) {}

  @Get('policy')
  @RequireOrcaAction('order_policy.read')
  @ApiOperation({ summary: 'UC-71: read the fixed own-seller COD hold policy' })
  @ApiOkEnvelope(OrderPolicyView)
  policy(@CurrentUser() actor: AuthPrincipal) {
    return this.lifecycle.policy(
      orcaDatabaseContext(actor, 'order_policy.read'),
    );
  }

  @Put('policy')
  @RequireOrcaAction('order_policy.update')
  @ApiOperation({
    summary: 'UC-71: version the fixed own-seller COD hold policy',
  })
  @ApiOkEnvelope(OrderPolicyView)
  @ApiErrorEnvelope(409, 'ORDERS.STALE_VERSION')
  savePolicy(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: OrderPolicyDto,
  ) {
    return this.lifecycle.savePolicy(
      orcaDatabaseContext(actor, 'order_policy.update'),
      input,
    );
  }

  @Get('policy/dispatch')
  @RequireOrcaAction('order_policy.read')
  @ApiOkEnvelope(SellerDispatchPolicyView)
  dispatchPolicy(@CurrentUser() actor: AuthPrincipal) {
    return this.lifecycle.dispatchPolicy(
      orcaDatabaseContext(actor, 'order_policy.read'),
    );
  }

  @Put('policy/dispatch')
  @RequireOrcaAction('order_policy.update')
  @ApiOkEnvelope(SellerDispatchPolicyView)
  @ApiErrorEnvelope(409, 'ORDERS.STALE_VERSION')
  saveDispatchPolicy(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: SellerDispatchPolicyDto,
  ) {
    return this.lifecycle.saveDispatchPolicy(
      orcaDatabaseContext(actor, 'order_policy.update'),
      input,
    );
  }

  @Post(':id/confirm-hold')
  @HttpCode(200)
  @RequireOrcaAction('orders.update')
  @ApiOperation({
    summary: 'UC-72: confirm a risky order or packed parcel COD hold',
  })
  @ApiOkEnvelope(OrderPolicyTransitionView)
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: ConfirmOrderHoldDto,
  ) {
    return this.lifecycle.transition(
      orcaDatabaseContext(actor, 'orders.update'),
      id,
      input.expectedVersion,
      'CONFIRM_HOLD',
      input.shipmentId,
    );
  }
}
