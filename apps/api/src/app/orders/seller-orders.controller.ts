import {
  Body,
  DefaultValuePipe,
  ParseBoolPipe,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';

import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
  ApiKeyManagementService,
} from '@orca/iam';
import {
  IngestOrderDto,
  OrderImportService,
  OrderListQueryDto,
  OrdersService,
  SellerOrdersService,
  SellerSheetConnectionService,
  ManagedSheetSetupService,
  ORDER_IMPORT_MAX_BYTES,
  orderIntakeError,
  type OrderSellerPrincipal,
  type OrderAccepted,
  type SellerOrderDetail,
  type SellerOrderPage,
  type OrderImportResult,
  type ExcelShipPolicy,
} from '@orca/orders';

import {
  ApiAcceptedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class ExcelShipPolicyDto {
  @ApiProperty({
    enum: ['SHOP_PAYS', 'CUSTOMER_FIXED', 'CUSTOMER_CARRIER_QUOTE'],
  })
  mode!: ExcelShipPolicy['mode'];
  @ApiPropertyOptional({ description: 'Whole VND for CUSTOMER_FIXED.' })
  agreedFeeVnd?: string;
}

class AutoCodDto {
  @ApiProperty({ enum: ['PENDING', 'PARTIAL', 'FINAL'] }) state!: string;
  @ApiProperty() goodsDueVnd!: string;
  @ApiProperty() fixedParcelCount!: number;
  @ApiProperty({ type: Number, nullable: true }) parcelCount!: number | null;
  @ApiProperty() fixedCodSubtotalVnd!: string;
  @ApiProperty({ type: String, nullable: true }) finalOrderCodVnd!:
    | string
    | null;
}

class AutoParcelCodDto {
  @ApiProperty() goodsDueVnd!: string;
  @ApiProperty({ type: String, nullable: true }) quotedFeeVnd!: string | null;
  @ApiProperty({ type: String, nullable: true }) finalCodVnd!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  approvalShipmentId!: string | null;
}

class SellerOrderDto {
  @ApiPropertyOptional({ enum: ['SALES', 'WITHDRAWAL'] }) kind?: string;
  @ApiPropertyOptional({
    enum: ['DIRECT'],
    description:
      'Owner only. COD contains the complete recipient collection; item values are declared allocation weights, not sale prices.',
  })
  collectionMode?: 'DIRECT';
  @ApiPropertyOptional({
    nullable: true,
    description:
      'Owner only. Seller-declared payment snapshot; null for legacy orders with unknown breakdown.',
    type: 'object',
    properties: {
      discountAmount: { type: 'string' },
      goodsPaidAmount: { type: 'string' },
      shippingChargeAmount: { type: 'string', nullable: true },
      shippingPaidAmount: { type: 'string', nullable: true },
    },
    required: [
      'discountAmount',
      'goodsPaidAmount',
      'shippingChargeAmount',
      'shippingPaidAmount',
    ],
  })
  paymentBreakdown?: Record<string, string | null> | null;
  @ApiPropertyOptional({
    type: ExcelShipPolicyDto,
    description: 'Seller Owner only.',
  })
  excelShipPolicy?: ExcelShipPolicyDto;
  @ApiPropertyOptional({ type: AutoCodDto, description: 'Seller Owner only.' })
  autoCod?: AutoCodDto;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() externalOrderCode!: string;
  @ApiProperty() sourceChannel!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ nullable: true }) holdReason!: string | null;
  @ApiProperty() version!: number;
  @ApiPropertyOptional({ description: 'Owner only, exact VND' })
  codAmount?: string;
  @ApiPropertyOptional({ description: 'Owner only, exact VND' })
  totalAmount?: string;
  @ApiPropertyOptional({ description: 'Owner only, exact VND' })
  declaredValue?: string;
  @ApiPropertyOptional({ description: 'Owner only, exact VND' })
  customerShippingFee?: string;
  @ApiPropertyOptional({
    enum: ['SENDER', 'RECIPIENT'],
    description: 'Owner only',
  })
  shippingFeePayer?: string;
}
class OrderLineDto {
  @ApiPropertyOptional({ enum: ['SNAPSHOT', 'CURRENT_CATALOG'] })
  identitySource?: string;
  @ApiPropertyOptional({ nullable: true }) sku?: string | null;
  @ApiPropertyOptional({ nullable: true }) productName?: string | null;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ minimum: 1 }) qty!: number;
  @ApiPropertyOptional({ description: 'Owner only, exact VND' })
  unitPrice?: string;
}
class OrderHistoryDto {
  @ApiProperty({ nullable: true }) fromStatus!: string | null;
  @ApiProperty() toStatus!: string;
  @ApiProperty({ nullable: true }) reason!: string | null;
  @ApiProperty({ format: 'date-time' }) changedAt!: string;
}
class OrderParcelDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() actualWeightG!: number;
}
class OrderShipmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty({ nullable: true }) trackingNumber!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty() bookingState!: string;
  @ApiProperty() active!: boolean;
  @ApiProperty() direction!: string;
  @ApiProperty({ nullable: true }) latestEvent!: {
    standardStatus: string;
    eventTime: string;
    isApplied: boolean;
  } | null;
}
class OrderAllocationLotDto {
  @ApiProperty({ nullable: true }) sku!: string | null;
  @ApiProperty() lotCode!: string;
  @ApiProperty({ nullable: true, format: 'date' }) expiresOn!: string | null;
  @ApiProperty() binCode!: string;
  @ApiProperty({ minimum: 1 }) qty!: number;
}
class OrderAllocationDto {
  @ApiProperty({ nullable: true }) reason!: string | null;
  @ApiProperty({ nullable: true }) ruleVersion!: number | null;
  @ApiProperty({ type: [OrderAllocationLotDto] })
  lots!: OrderAllocationLotDto[];
}
class OrderAllocationCostDto {
  @ApiProperty({
    nullable: true,
    description:
      'Order-level incremental estimated freight versus the nearest feasible plan, integer VND. Already part of selected freight; never a second charge.',
  })
  extraShippingFeeVnd!: string | null;
  @ApiProperty({
    nullable: true,
    description:
      'Order-level reduction in expected stock write-off versus the nearest plan, integer VND.',
  })
  savedGoodsValueVnd!: string | null;
  @ApiProperty({
    enum: [false],
    description: 'Bounded search does not establish a global optimum.',
  })
  globalOptimum!: false;
}
class OrderFulfillmentDto {
  @ApiPropertyOptional({
    type: OrderAllocationCostDto,
    description:
      'Seller Owner only; the same order-level summary may be attached to multiple children and must not be summed.',
  })
  allocationCost?: OrderAllocationCostDto;
  @ApiProperty({ type: OrderAllocationDto }) allocation!: OrderAllocationDto;
  @ApiPropertyOptional({ nullable: true }) warehouseName?: string | null;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() sequenceNo!: number;
  @ApiProperty() status!: string;
  @ApiPropertyOptional({ description: 'Owner only, exact VND' })
  codAmount?: string;
  @ApiProperty({ type: [OrderLineDto] }) items!: OrderLineDto[];
  @ApiPropertyOptional({
    type: AutoParcelCodDto,
    description: 'Seller Owner only.',
  })
  autoCod?: AutoParcelCodDto;
  @ApiProperty({ type: [OrderParcelDto] }) parcels!: OrderParcelDto[];
  @ApiProperty({ type: [OrderShipmentDto] }) shipments!: OrderShipmentDto[];
}
class SellerOrderDetailDto extends SellerOrderDto {
  @ApiPropertyOptional({
    description:
      'Scheduled BACKORDER reminder visible while the order is still waiting',
  })
  backorderReminder?: boolean;
  @ApiPropertyOptional({ nullable: true }) provinceName?: string | null;
  @ApiPropertyOptional({ nullable: true }) wardName?: string | null;
  @ApiPropertyOptional({ description: 'Owner only' }) recipientName?: string;
  @ApiPropertyOptional({ description: 'Owner only' }) recipientPhone?: string;
  @ApiPropertyOptional({ description: 'Owner only' }) recipientAddress?: string;
  @ApiPropertyOptional({ nullable: true, description: 'Owner only' })
  deliveryNote?: string | null;
  @ApiPropertyOptional({ description: 'Owner only' }) toProvinceCode?: string;
  @ApiPropertyOptional({ description: 'Owner only' }) toWardCode?: string;
  @ApiProperty({ type: [OrderLineDto] }) items!: OrderLineDto[];
  @ApiProperty({ type: [OrderHistoryDto] }) statusHistory!: OrderHistoryDto[];
  @ApiProperty({ type: [OrderFulfillmentDto] })
  fulfillmentOrders!: OrderFulfillmentDto[];
}
class AcceptedDto {
  @ApiPropertyOptional() replayed?: boolean;
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ enum: ['RECEIVED'] }) status!: string;
}
class SheetConnectionDto {
  @ApiProperty({ enum: ['NOT_CONFIGURED', 'CONFIGURED'] }) status!: string;
  @ApiProperty({ nullable: true }) spreadsheetUrl!: string | null;
  @ApiProperty({ nullable: true }) name!: string | null;
  @ApiProperty({ nullable: true }) pollIntervalSeconds!: number | null;
  @ApiProperty({ nullable: true, format: 'date-time' }) lastOrderReceivedAt!:
    | string
    | null;
  @ApiPropertyOptional() upgradeAvailable?: boolean;
  @ApiPropertyOptional() previousSpreadsheetUrl?: string;
  @ApiPropertyOptional() setupAvailable?: boolean;
  @ApiPropertyOptional({ enum: ['NONE', 'PREPARING', 'FAILED'] })
  setupState?: string;
}
class ImportIssueDto {
  @ApiProperty() field!: string;
  @ApiProperty({
    enum: [
      'QUANTITY',
      'MISSING_PRICE',
      'MONEY',
      'MAX_AMOUNT',
      'FREE_SHIPPING',
      'INCONSISTENT',
      'INVALID',
    ],
  })
  reason!: string;
  @ApiPropertyOptional() amount?: string;
  @ApiPropertyOptional() maximum?: string;
  @ApiPropertyOptional() row?: number;
  @ApiPropertyOptional() column?: string;
}
class ImportRowDto {
  @ApiPropertyOptional() existing?: boolean;
  @ApiPropertyOptional({ type: [ImportIssueDto] }) issues?: ImportIssueDto[];
  @ApiProperty() row!: number;
  @ApiProperty() rowId!: string;
  @ApiProperty({ enum: ['ACCEPTED', 'REJECTED', 'READY'] }) status!: string;
  @ApiPropertyOptional() externalOrderCode?: string;
  @ApiPropertyOptional({ type: [Number] }) excelRows?: number[];
  @ApiPropertyOptional() orderId?: string;
  @ApiPropertyOptional() code?: string;
  @ApiPropertyOptional({ type: [String] }) fields?: string[];
  @ApiPropertyOptional({ type: ExcelShipPolicyDto })
  excelShipPolicy?: ExcelShipPolicyDto;
  @ApiPropertyOptional() goodsDueVnd?: string;
  @ApiPropertyOptional({ type: String, nullable: true }) finalOrderCodVnd?:
    | string
    | null;
}
class ImportDto {
  @ApiPropertyOptional() ready?: number;
  @ApiProperty({ type: [ImportRowDto] }) items!: ImportRowDto[];
  @ApiProperty() accepted!: number;
  @ApiProperty() rejected!: number;
}
class TemplateDto {
  @ApiProperty() fileName!: string;
  @ApiProperty({ description: 'XLSX bytes encoded as base64' })
  contentBase64!: string;
}
class OrderLocationDto {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['PROVINCE', 'WARD'] }) type!: string;
  @ApiProperty({ nullable: true }) parentCode!: string | null;
}

function sellerIntakeContext(actor: AuthPrincipal): OrderSellerPrincipal {
  const context = orcaDatabaseContext(actor, 'orders.create');
  if (context.actorScope !== 'TENANT')
    throw orderIntakeError(
      'AUTH.FORBIDDEN',
      'AUTHORIZATION',
      'Seller Owner access is required.',
    );
  return {
    actorScope: 'TENANT',
    tenantId: context.tenantId,
    sellerUserId: context.sellerUserId,
    action: 'orders.create',
  };
}

@ApiTags('seller-orders')
@ApiBearerAuth()
@RequireRoles('SELLER_OWNER', 'SELLER_STAFF')
@RequireOrcaAction('orders.read')
@ApiErrorEnvelope(400, 'Invalid input')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Seller scope or action denied')
@Controller('v1/orders')
export class SellerOrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly reader: SellerOrdersService,
    private readonly importer: OrderImportService,
    private readonly sheetConnection: SellerSheetConnectionService,
    private readonly managedSheets: ManagedSheetSetupService,
    private readonly channelKeys: ApiKeyManagementService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List own seller orders by status, channel and UTC date range',
    description: 'Seller Staff responses omit all financial fields.',
  })
  @ApiPaginatedEnvelope(SellerOrderDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: OrderListQueryDto,
  ): Promise<SellerOrderPage> {
    return this.reader.list(
      orcaDatabaseContext(actor, 'orders.read'),
      query,
      actor.roles.includes('SELLER_OWNER'),
    );
  }

  @Get('import-template')
  @RequireOrcaAction('orders.create')
  @ApiOperation({
    summary:
      'Download the Vietnamese XLSX template with own product/address dropdowns (UC-67)',
  })
  @ApiOkEnvelope(TemplateDto)
  template(
    @CurrentUser() actor: AuthPrincipal,
    @Query('detailed', new DefaultValuePipe(false), ParseBoolPipe)
    detailed = false,
  ): Promise<{ fileName: string; contentBase64: string }> {
    return detailed
      ? this.importer.template(sellerIntakeContext(actor), false, true)
      : this.importer.template(sellerIntakeContext(actor));
  }

  @Get('sheet-template')
  @RequireOrcaAction('orders.create')
  @ApiOperation({
    summary: 'Download readable Google Sheets source template with own catalog',
  })
  @ApiOkEnvelope(TemplateDto)
  sheetTemplate(@CurrentUser() actor: AuthPrincipal) {
    return this.importer.template(sellerIntakeContext(actor), true);
  }

  @Get('sheet-connection')
  @RequireRoles('SELLER_OWNER')
  @RequireOrcaAction('orders.create')
  @ApiOperation({
    summary:
      'Own seller Google Sheets binding provisioned alongside n8n (UC-69)',
    description:
      'CONFIGURED is a saved binding, not proof of live Google OAuth health. No credentials or workflow URLs are exposed.',
  })
  @ApiOkEnvelope(SheetConnectionDto)
  sheetStatus(@CurrentUser() actor: AuthPrincipal) {
    return this.sheetConnection.get(sellerIntakeContext(actor));
  }

  @Post('sheet-connection')
  @HttpCode(200)
  @RequireRoles('SELLER_OWNER')
  @RequireOrcaAction('orders.create')
  @ApiOperation({
    summary:
      'Create and connect an ORCA-managed order sheet for the authenticated owner (UC-69)',
    description:
      'No seller credentials, tenant, email or sheet URL are accepted from the request. Scoped channel credentials stay server-side. Retry preserves the setup identity.',
  })
  @ApiOkEnvelope(SheetConnectionDto)
  async createSheet(@CurrentUser() actor: AuthPrincipal) {
    const context = sellerIntakeContext(actor);
    const existing = await this.sheetConnection.get(context);
    if (existing.status === 'CONFIGURED' && !existing.upgradeAvailable)
      return existing;
    await this.managedSheets.create(context, actor.email, () =>
      this.channelKeys.issueKey(actor, {
        name: 'ORCA managed Google Sheets',
        scopes: ['orders:write'],
      }),
    );
    return this.sheetConnection.get(context);
  }

  @Get('locations')
  @RequireOrcaAction('orders.create')
  @ApiOperation({
    summary: 'Address names for seller order entry; codes remain internal',
  })
  @ApiOkEnvelope(OrderLocationDto, { isArray: true })
  locations(@CurrentUser() actor: AuthPrincipal) {
    return this.importer.locations(sellerIntakeContext(actor));
  }

  @Post('import-preview')
  @HttpCode(200)
  @RequireOrcaAction('orders.create')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({
    summary: 'Check Excel data without creating orders',
    description:
      'READY validates cells, recipient schema, address names and SKU resolution. Live service and stock/product lifecycle rules are checked again on submission.',
  })
  @ApiOkEnvelope(ImportDto)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: ORDER_IMPORT_MAX_BYTES, files: 1, fields: 0 },
    }),
  )
  preview(
    @CurrentUser() actor: AuthPrincipal,
    @UploadedFile() file?: { buffer: Buffer; originalname: string },
  ): Promise<OrderImportResult> {
    if (!file || !file.originalname.toLowerCase().endsWith('.xlsx'))
      throw orderIntakeError(
        'ORDERS.INVALID_WORKBOOK',
        'VALIDATION',
        'Upload an XLSX workbook.',
      );
    return this.importer.import(sellerIntakeContext(actor), file.buffer, true);
  }

  @Post('import')
  @HttpCode(200)
  @RequireOrcaAction('orders.create')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({
    summary:
      'Import up to 100 Excel rows through the durable ingest pipeline (UC-67)',
    description:
      'Seller template: Vietnamese columns, product/province/ward dropdowns, one product per line, repeated optional order code groups lines. Hidden generated references preserve retries. No JSON or address codes required. Legacy Orders worksheets remain supported. Each order is accepted atomically; invalid groups are rejected.',
  })
  @ApiOkEnvelope(ImportDto)
  @ApiErrorEnvelope(413, 'File exceeds 1 MiB')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: ORDER_IMPORT_MAX_BYTES, files: 1, fields: 0 },
    }),
  )
  import(
    @CurrentUser() actor: AuthPrincipal,
    @UploadedFile() file?: { buffer: Buffer; originalname: string },
  ): Promise<OrderImportResult> {
    const context = sellerIntakeContext(actor);
    if (!file || !file.originalname.toLowerCase().endsWith('.xlsx'))
      throw orderIntakeError(
        'ORDERS.INVALID_WORKBOOK',
        'VALIDATION',
        'Upload an XLSX workbook.',
      );
    return this.importer.import(context, file.buffer);
  }

  @Post()
  @HttpCode(202)
  @RequireOrcaAction('orders.create')
  @ApiOperation({
    summary: 'Manually accept a sales order (UC-66)',
    description:
      'Same schema, transaction, outbox and normalization as API key ingest. Seller identity comes from the session; no warehouse/carrier selection.',
  })
  @ApiHeader({ name: 'X-Idempotency-Key', required: true })
  @ApiAcceptedEnvelope(AcceptedDto)
  @ApiErrorEnvelope(402, 'Payment required')
  @ApiErrorEnvelope(409, 'Idempotency or external order code conflict')
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Headers('x-idempotency-key') key: string | undefined,
    @Body() input: IngestOrderDto,
  ): Promise<OrderAccepted> {
    return this.orders.ingest(sellerIntakeContext(actor), key, input);
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'Read own order, sub-orders, parcels and chronological status history',
    description:
      'History capped at 200 entries, sub-orders at 100, shipments at 300. Staff projection omits recipient and money; carrier cost, credential and label URLs are never returned.',
  })
  @ApiOkEnvelope(SellerOrderDetailDto)
  @ApiErrorEnvelope(404, 'Order not found in own seller account')
  detail(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<SellerOrderDetail> {
    return this.reader.detail(
      orcaDatabaseContext(actor, 'orders.read'),
      id,
      actor.roles.includes('SELLER_OWNER'),
    );
  }
}
