import {
  Body,
  Controller,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import {
  DispatchReviewPort,
  type DispatchConfirmRow,
  type DispatchReviewRow,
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
  ConfirmDispatchDto,
  DispatchSuggestionsDto,
} from './dispatch-review.dto';

function sellerOwner(
  user: AuthPrincipal,
  action: 'freight_quote.read' | 'orders.update',
): QuoteActor {
  const context = orcaDatabaseContext(user, action);
  if (context.actorScope !== 'TENANT' || !user.roles.includes('SELLER_OWNER')) {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.FORBIDDEN',
      message: 'Seller Owner tenant scope is required',
    });
  }
  if (user.serviceStatus === 'SUSPENDED' || user.serviceStatus === 'CLOSED') {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.ACCOUNT_SUSPENDED',
      message: 'The seller account cannot review dispatch',
    });
  }
  return {
    tenantId: context.tenantId,
    sellerUserId: context.sellerUserId,
    sellerStatus: user.serviceStatus ?? undefined,
  };
}

class ParcelOfferView {
  @ApiProperty() parcelRef!: string;
  @ApiProperty() carrierName!: string;
  @ApiProperty() serviceName!: string;
  @ApiProperty() amountVnd!: string;
}

class OrderOptionView {
  @ApiProperty({ format: 'uuid' }) optionRef!: string;
  @ApiProperty({ type: [ParcelOfferView] }) parcels!: ParcelOfferView[];
  @ApiProperty() totalVnd!: string;
}

class DispatchSuggestionBatchView {
  @ApiProperty({
    type: 'array',
    items: {
      oneOf: [
        {
          type: 'object',
          required: ['orderId', 'state', 'recommendedRef', 'options'],
          properties: {
            orderId: { type: 'string', format: 'uuid' },
            state: { type: 'string', enum: ['QUOTED'] },
            recommendedRef: { type: 'string', format: 'uuid' },
            expiresAt: { type: 'string', format: 'date-time' },
            sourceRevision: { type: 'string' },
            options: {
              type: 'array',
              items: { $ref: '#/components/schemas/OrderOptionView' },
            },
          },
        },
        {
          type: 'object',
          required: ['orderId', 'state', 'reason'],
          properties: {
            orderId: { type: 'string', format: 'uuid' },
            state: { type: 'string', enum: ['UNAVAILABLE'] },
            reason: { type: 'string' },
          },
        },
      ],
    },
  })
  items!: readonly DispatchReviewRow[];
}

class DispatchConfirmationBatchView {
  @ApiProperty({
    type: 'array',
    items: {
      oneOf: [
        {
          type: 'object',
          required: ['orderId', 'state'],
          properties: {
            orderId: { type: 'string', format: 'uuid' },
            state: { type: 'string', enum: ['ACCEPTED'] },
          },
        },
        {
          type: 'object',
          required: ['orderId', 'state', 'reason'],
          properties: {
            orderId: { type: 'string', format: 'uuid' },
            state: { type: 'string', enum: ['REJECTED'] },
            reason: { type: 'string' },
          },
        },
      ],
    },
  })
  items!: readonly DispatchConfirmRow[];
}

@ApiTags('Seller - Dispatch review')
@ApiBearerAuth()
@Controller('v1/seller/dispatch-review')
@RequireRoles('SELLER_OWNER')
export class DispatchReviewController {
  constructor(private readonly review: DispatchReviewPort) {}

  @Post('suggestions')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RequireOrcaAction('freight_quote.read')
  @ApiOperation({
    summary: 'Estimate options for a batch of Seller-review orders',
  })
  @ApiExtraModels(OrderOptionView, ParcelOfferView)
  @ApiOkEnvelope(DispatchSuggestionBatchView)
  async suggest(
    @CurrentUser() user: AuthPrincipal,
    @Body() dto: DispatchSuggestionsDto,
  ): Promise<DispatchSuggestionBatchView> {
    const items = await this.review.suggest(
      sellerOwner(user, 'freight_quote.read'),
      dto,
    );
    return { items };
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RequireOrcaAction('orders.update')
  @ApiOperation({
    summary: 'Confirm selected estimated shipping options before picking',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOkEnvelope(DispatchConfirmationBatchView)
  @ApiErrorEnvelope(HttpStatus.CONFLICT, 'ORDERS.IDEMPOTENCY_CONFLICT')
  async confirm(
    @CurrentUser() user: AuthPrincipal,
    @Headers('idempotency-key') key: string | undefined,
    @Body() dto: ConfirmDispatchDto,
  ): Promise<DispatchConfirmationBatchView> {
    const actor = sellerOwner(user, 'orders.update');
    if (!key || !/^[A-Za-z0-9._-]{1,128}$/.test(key)) {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'ORDERS.INVALID_IDEMPOTENCY_KEY',
        message:
          'Supply Idempotency-Key (1–128 ASCII letters, digits, dot, underscore or hyphen).',
      });
    }
    const items = await this.review.confirm(actor, dto.items, key);
    return { items };
  }
}
