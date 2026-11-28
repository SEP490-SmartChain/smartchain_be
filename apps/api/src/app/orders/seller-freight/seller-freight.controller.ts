import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  OrderFreightPort,
  OriginScopePort,
  SellerQuotePort,
  type EstimateResult,
  type OrderFreightRow,
  type Origin,
  type QuoteActor,
} from '@orca/dispatch';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import { ApplicationError } from '@orca/shared';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../../common/openapi/api-envelope.decorator';
import {
  EstimateRequestDto,
  EstimateResultSwaggerDto,
  OrderFreightBatchResponseDto,
  OrderLookupRequestDto,
  OrderStatusRequestDto,
  OriginListResponseDto,
} from './seller-freight.dto';

function toSellerOwnerActor(
  user: AuthPrincipal,
  action: 'freight_quote.read' | 'orders.read',
): QuoteActor {
  const hasPlatformRole = user.roles.some((role) =>
    [
      'ORCA_ADMIN',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
      'WAREHOUSE_STAFF',
      'ORCA_ACCOUNTANT',
      'SUPER_ADMIN',
    ].includes(role),
  );
  if (
    user.actorScope !== 'TENANT' ||
    !user.tenantId ||
    !user.userId ||
    hasPlatformRole ||
    !user.roles.includes('SELLER_OWNER')
  ) {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.FORBIDDEN',
      message: 'Seller Owner tenant scope is required',
    });
  }

  if (
    action === 'freight_quote.read' &&
    (user.serviceStatus === 'SUSPENDED' || user.serviceStatus === 'CLOSED')
  ) {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.ACCOUNT_SUSPENDED',
      message: 'Seller account is suspended for new freight quotes',
    });
  }

  const context = orcaDatabaseContext(
    {
      ...user,
      sellerStatus:
        user.serviceStatus === 'SUSPENDED' || user.serviceStatus === 'CLOSED'
          ? 'SUSPENDED'
          : user.serviceStatus === 'ACTIVE'
            ? 'ACTIVE'
            : undefined,
    },
    action,
  );
  if (context.actorScope !== 'TENANT') {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.FORBIDDEN',
      message: 'Seller Owner tenant scope is required',
    });
  }

  return {
    tenantId: context.tenantId,
    sellerUserId: context.sellerUserId,
    sellerStatus: user.serviceStatus ?? undefined,
  };
}

@ApiTags('Seller - Freight Estimates')
@ApiBearerAuth()
@Controller('v1/seller/freight-estimates')
@RequireRoles('SELLER_OWNER')
export class SellerFreightController {
  constructor(
    private readonly originScope: OriginScopePort,
    private readonly sellerQuote: SellerQuotePort,
    private readonly orderFreight: OrderFreightPort,
  ) {}

  @Get('origins')
  @Header('Cache-Control', 'no-store')
  @RequireOrcaAction('freight_quote.read')
  @ApiOperation({
    summary:
      'List ORCA fulfillment warehouses currently eligible under the Seller contract',
  })
  @ApiOkEnvelope(OriginListResponseDto)
  @ApiErrorEnvelope(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED')
  @ApiErrorEnvelope(HttpStatus.FORBIDDEN, 'FORBIDDEN')
  async listOrigins(
    @CurrentUser() user: AuthPrincipal,
  ): Promise<{ items: Origin[] }> {
    const actor = toSellerOwnerActor(user, 'freight_quote.read');
    const items = await this.originScope.list(actor);
    return { items };
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RequireOrcaAction('freight_quote.read')
  @ApiOperation({
    summary:
      'Quote one assumed parcel from an eligible contract warehouse across ECONOMY/BALANCED/EXPRESS without side effects',
  })
  @ApiOkEnvelope(EstimateResultSwaggerDto)
  @ApiErrorEnvelope(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR')
  @ApiErrorEnvelope(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED')
  @ApiErrorEnvelope(HttpStatus.FORBIDDEN, 'FORBIDDEN')
  @ApiErrorEnvelope(HttpStatus.NOT_FOUND, 'ORIGIN_NOT_FOUND')
  @ApiErrorEnvelope(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMIT_EXCEEDED')
  @ApiErrorEnvelope(HttpStatus.SERVICE_UNAVAILABLE, 'TEMPORARILY_UNAVAILABLE')
  async estimate(
    @CurrentUser() user: AuthPrincipal,
    @Body() dto: EstimateRequestDto,
  ): Promise<EstimateResult> {
    const actor = toSellerOwnerActor(user, 'freight_quote.read');
    return this.sellerQuote.estimate(actor, {
      originWarehouseId: dto.originWarehouseId,
      toProvinceCode: dto.toProvinceCode,
      toWardCode: dto.toWardCode,
      parcel: {
        weightG: dto.parcel.weightG,
        lengthCm: dto.parcel.lengthCm,
        widthCm: dto.parcel.widthCm,
        heightCm: dto.parcel.heightCm,
        itemCount: dto.parcel.itemCount,
      },
      declaredValueVnd: dto.declaredValueVnd,
      codVnd: dto.codVnd,
    });
  }

  @Post('order-status')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RequireOrcaAction('orders.read')
  @ApiOperation({
    summary:
      'Read recorded outbound freight and pre-booking freight status for up to 100 seller orders (zero carrier calls)',
  })
  @ApiOkEnvelope(OrderFreightBatchResponseDto)
  @ApiErrorEnvelope(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR')
  @ApiErrorEnvelope(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED')
  @ApiErrorEnvelope(HttpStatus.FORBIDDEN, 'FORBIDDEN')
  async orderStatus(
    @CurrentUser() user: AuthPrincipal,
    @Body() dto: OrderStatusRequestDto,
  ): Promise<{ items: readonly OrderFreightRow[] }> {
    const actor = toSellerOwnerActor(user, 'orders.read');
    const items = await this.orderFreight.status(
      actor,
      dto.orderIds,
      dto.includeDispatchReview,
    );
    return { items };
  }

  @Post('order-lookup')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RequireOrcaAction('orders.read')
  @ApiOperation({
    summary:
      'Explicitly look up outbound freight for up to 5 orders, reading recorded billing events and quoting unbooked parcels only',
  })
  @ApiOkEnvelope(OrderFreightBatchResponseDto)
  @ApiErrorEnvelope(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR')
  @ApiErrorEnvelope(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED')
  @ApiErrorEnvelope(HttpStatus.FORBIDDEN, 'FORBIDDEN')
  @ApiErrorEnvelope(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMIT_EXCEEDED')
  @ApiErrorEnvelope(HttpStatus.SERVICE_UNAVAILABLE, 'TEMPORARILY_UNAVAILABLE')
  async orderLookup(
    @CurrentUser() user: AuthPrincipal,
    @Body() dto: OrderLookupRequestDto,
  ): Promise<{ items: readonly OrderFreightRow[] }> {
    const actor = toSellerOwnerActor(user, 'orders.read');
    const items = await this.orderFreight.lookup(
      actor,
      dto.items,
      dto.includeDispatchReview,
    );
    return { items };
  }
}
