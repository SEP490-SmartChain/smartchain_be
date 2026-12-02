import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
  OmitType,
} from '@nestjs/swagger';
import {
  CurrentUser,
  orcaDatabaseContext,
  RequireOrcaAction,
  RequireRoles,
  type AuthPrincipal,
} from '@orca/iam';
import {
  CreateWithdrawalDto,
  WithdrawalAddressDto,
  WithdrawalOptionsQueryDto,
  SellerWithdrawalService,
} from '@orca/orders';
import {
  ApiAcceptedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

class AddressView extends OmitType(WithdrawalAddressDto, [
  'expectedVersion',
] as const) {
  @ApiProperty() version!: number;
}
class SuggestedAddressView {
  @ApiProperty() recipientName!: string;
  @ApiProperty() recipientPhone!: string;
  @ApiProperty() address!: string;
  @ApiProperty() provinceCode!: string;
  @ApiProperty() wardCode!: string;
}
class ChoiceView {
  @ApiProperty() warehouseId!: string;
  @ApiProperty() warehouseName!: string;
  @ApiProperty() productId!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() lotId!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty() availableQty!: number;
}
class OptionsView {
  @ApiProperty({ type: AddressView, nullable: true })
  address!: AddressView | null;
  @ApiPropertyOptional({ type: SuggestedAddressView, nullable: true })
  suggestedAddress?: SuggestedAddressView | null;
  @ApiProperty({ type: [ChoiceView] }) items!: ChoiceView[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
class AcceptedWithdrawal {
  @ApiProperty() orderId!: string;
  @ApiProperty({ enum: ['VALIDATED'] }) status!: string;
  @ApiPropertyOptional() replayed?: boolean;
}
class LocationView {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['PROVINCE', 'WARD'] }) type!: string;
  @ApiProperty({ type: String, nullable: true }) parentCode!: string | null;
}
@Controller('v1/orders/withdrawals')
@ApiTags('seller-withdrawal')
@ApiBearerAuth()
@RequireRoles('SELLER_OWNER')
@ApiErrorEnvelope(400, 'Invalid withdrawal request')
@ApiErrorEnvelope(403, 'Live Seller Owner scope required')
@ApiErrorEnvelope(409, 'Changed address version or request payload')
@ApiErrorEnvelope(
  422,
  'Debt, service state or eligible stock prevents withdrawal',
)
export class SellerWithdrawalController {
  constructor(private readonly withdrawals: SellerWithdrawalService) {}
  @Get('options')
  @RequireOrcaAction('withdrawal.create')
  @ApiOperation({
    summary:
      'UC-79: registered return address and eligible named warehouse/SKU/lots; cursor pages of 200',
  })
  @ApiOkEnvelope(OptionsView)
  options(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: WithdrawalOptionsQueryDto,
  ) {
    return this.withdrawals.options(
      orcaDatabaseContext(actor, 'withdrawal.create'),
      query.cursor,
      query.includeSuggestedAddress === true,
    );
  }
  @Get('locations')
  @RequireOrcaAction('withdrawal.create')
  @ApiOperation({
    summary: 'Administrative names for the registered withdrawal address',
  })
  @ApiOkEnvelope(LocationView, { isArray: true })
  locations(@CurrentUser() actor: AuthPrincipal) {
    return this.withdrawals.locations(
      orcaDatabaseContext(actor, 'withdrawal.create'),
    );
  }
  @Put('address')
  @RequireOrcaAction('withdrawal.update')
  @ApiOperation({
    summary:
      'Register the seller return address with an optimistic version and audit event',
  })
  @ApiOkEnvelope(AddressView)
  register(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: WithdrawalAddressDto,
  ) {
    return this.withdrawals.registerAddress(
      orcaDatabaseContext(actor, 'withdrawal.update'),
      input,
    );
  }
  @Post()
  @HttpCode(202)
  @RequireOrcaAction('withdrawal.create')
  @ApiOperation({
    summary:
      'UC-79: accept a named-lot withdrawal to the registered address; zero COD, no sales quota',
    description:
      'clientRequestId must be preserved on retry; accepted work enters asynchronous allocation/picking. No return-address override is accepted.',
  })
  @ApiAcceptedEnvelope(AcceptedWithdrawal)
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: CreateWithdrawalDto,
  ) {
    return this.withdrawals.create(
      orcaDatabaseContext(actor, 'withdrawal.create'),
      input,
    );
  }
}
