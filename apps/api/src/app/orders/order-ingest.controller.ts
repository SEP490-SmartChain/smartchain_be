import { Body, Controller, Get, Headers, HttpCode, Post } from '@nestjs/common';
import {
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';

import {
  ApiKeyRoute,
  CurrentApiClient,
  type ApiKeyPrincipal,
} from '@smartchain/iam';
import {
  IngestOrderDto,
  OrdersService,
  ChannelOrderEntryService,
  FriendlyChannelOrderDto,
  type OrderAccepted,
} from '@smartchain/orders';

import {
  ApiAcceptedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import { API_KEY_SECURITY } from '../common/openapi/swagger';

class OrderAcceptedDto implements OrderAccepted {
  @ApiPropertyOptional() replayed?: boolean;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({
    enum: ['RECEIVED'],
    description:
      'Durably accepted; normalization and allocation have not completed',
  })
  status!: 'RECEIVED';
}
class ChannelEntryProductDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() name!: string;
}
class ChannelEntryLocationDto {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['PROVINCE', 'WARD'] }) type!: string;
  @ApiProperty({ nullable: true }) parentCode!: string | null;
}
class ChannelEntryOptionsDto {
  @ApiProperty({ type: [ChannelEntryProductDto] })
  products!: ChannelEntryProductDto[];
  @ApiProperty({ type: [ChannelEntryLocationDto] })
  locations!: ChannelEntryLocationDto[];
}

@ApiTags('ingest')
@ApiSecurity(API_KEY_SECURITY)
@ApiKeyRoute('orders:write')
@Controller('v1/ingest/orders')
export class OrderIngestController {
  constructor(
    private readonly orders: OrdersService,
    private readonly entry: ChannelOrderEntryService,
  ) {}

  @Get('entry-options')
  @ApiOperation({
    summary:
      'Basic own-seller product and address names for a channel storefront',
    description:
      'Requires a live orders:write key. No prices, inventory, finance or credentials are exposed.',
  })
  @ApiOkEnvelope(ChannelEntryOptionsDto)
  options(@CurrentApiClient() client: ApiKeyPrincipal) {
    return this.entry.options(client);
  }

  @Post('entry')
  @HttpCode(202)
  @ApiHeader({ name: 'X-Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Accept channel orders using SKU and address names',
    description:
      'Channel adapters build items from ordinary sheet columns. ORCA resolves own-seller products and address names, then uses the original durable intake pipeline.',
  })
  @ApiAcceptedEnvelope(OrderAcceptedDto)
  entryOrder(
    @CurrentApiClient() client: ApiKeyPrincipal,
    @Headers('x-idempotency-key') key: string | undefined,
    @Body() input: FriendlyChannelOrderDto,
  ) {
    return this.entry.create(client, key, input);
  }

  @Post()
  @HttpCode(202)
  @ApiHeader({
    name: 'X-Idempotency-Key',
    required: true,
    description:
      '1–128 ASCII letters, digits, dot, underscore or hyphen; preserve across retries',
  })
  @ApiOperation({
    summary: 'Durably accept a sales order for asynchronous normalization',
    description:
      'Seller identity comes from X-Api-Key (orders:write). Same key and payload return the original 202 response. Different payload returns 409. No warehouse/carrier selector.',
  })
  @ApiAcceptedEnvelope(
    OrderAcceptedDto,
    'Order and outbox committed; processing reference',
  )
  @ApiErrorEnvelope(
    400,
    'Invalid phone, address, money, items or idempotency key',
  )
  @ApiErrorEnvelope(401, 'API key missing, malformed, expired or revoked')
  @ApiErrorEnvelope(
    402,
    'Debt blocked: settle charges on /billing (billing stub until week 7)',
  )
  @ApiErrorEnvelope(403, 'Missing orders:write or inactive seller service')
  @ApiErrorEnvelope(
    409,
    'Idempotency payload conflict or duplicate external order code',
  )
  @ApiErrorEnvelope(413, 'Request body exceeds the JSON size limit')
  ingest(
    @CurrentApiClient() client: ApiKeyPrincipal,
    @Headers('x-idempotency-key') key: string | undefined,
    @Body() input: IngestOrderDto,
  ): Promise<OrderAccepted> {
    return this.orders.ingest(client, key, input);
  }
}
