import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProduces,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  ReturnWorkflowService,
  ReturnStockService,
  ReturnRequestDto,
  ReturnAuthorizeDto,
  ReturnCancelDto,
  ReturnArrivalDto,
  ReturnInspectDto,
  ReturnReviewDto,
  ReturnStockDto,
  WorkflowEvidenceDto,
  WorkflowListQueryDto,
} from '@orca/inventory';
import type { OrcaDatabaseAction } from '@orca/db';
import { ShipmentLabelStorage } from '@orca/shared';
import { RawResponse } from '../common/http/raw-response.decorator';
import {
  ApiCreatedEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import {
  ReturnPageResponseDto,
  ReturnEligiblePageResponseDto,
  ReturnBinPageResponseDto,
  ReturnPickupDefaultResponseDto,
  ReturnOriginWarehousesViewDto,
} from './return-workflow-response.dto';
class ReturnResultDto {
  @ApiProperty() id!: string;
  @ApiProperty() version!: number;
  @ApiProperty() status!: string;
}
class ReturnEvidenceDto {
  @ApiProperty() method!: string;
  @ApiProperty() uploadUrl!: string;
  @ApiProperty() expiresInSeconds!: number;
  @ApiProperty({ type: Object }) headers!: object;
}
class ReturnDownloadDto {
  @ApiProperty() downloadUrl!: string;
  @ApiProperty() expiresInSeconds!: number;
}
@ApiTags('returns')
@ApiBearerAuth()
@Controller('v1/warehouses/:warehouseId/returns')
export class ReturnWorkflowController {
  constructor(
    private readonly service: ReturnWorkflowService,
    private readonly stock: ReturnStockService,
    private readonly labels: ShipmentLabelStorage,
  ) {}
  private context(
    actor: AuthPrincipal,
    action: OrcaDatabaseAction,
    warehouseId: string,
  ) {
    return orcaDatabaseContext(actor, action, { warehouseId });
  }
  @Get('bins')
  @RequireOrcaAction('returns.read')
  @RequireRoles('WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER')
  @ApiOperation({
    summary:
      'Bounded active storage/quarantine bin options in the assigned warehouse',
  })
  @ApiOkEnvelope(ReturnBinPageResponseDto)
  bins(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
  ) {
    return this.service.bins(this.context(actor, 'returns.read', wh));
  }
  @Get()
  @RequireOrcaAction('returns.read')
  @ApiOperation({
    summary: 'Seller/warehouse scoped return queue with private evidence links',
  })
  @ApiOkEnvelope(ReturnPageResponseDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Query() q: WorkflowListQueryDto,
  ) {
    return this.service.list(this.context(actor, 'returns.read', wh), q.cursor);
  }
  @Get(':returnId/labels/:shipmentId')
  @RequireOrcaAction('returns.read')
  @RequireRoles('SELLER_OWNER')
  @RawResponse()
  @ApiProduces('application/pdf')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async label(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', ParseUUIDPipe) wh: string,
    @Param('returnId', ParseUUIDPipe) returnId: string,
    @Param('shipmentId', ParseUUIDPipe) shipmentId: string,
  ) {
    const key = await this.service.returnLabelKey(
      this.context(actor, 'returns.read', wh),
      returnId,
      shipmentId,
    );
    return new StreamableFile(await this.labels.get(key), {
      type: 'application/pdf',
      disposition: 'inline',
    });
  }
  @Get('eligible')
  @RequireOrcaAction('returns.create')
  @ApiOperation({
    summary:
      'Delivered original provenance and remaining requestable quantities',
  })
  @ApiOkEnvelope(ReturnEligiblePageResponseDto)
  eligible(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Query() q: WorkflowListQueryDto,
  ) {
    return this.service.eligible(
      this.context(actor, 'returns.create', wh),
      q.cursor,
    );
  }
  @Get('eligible/:fulfillmentOrderId/pickup')
  @RequireOrcaAction('returns.create')
  @ApiOperation({
    summary:
      'Original recipient of one delivered parcel, used to prefill the return pickup',
  })
  @ApiOkEnvelope(ReturnPickupDefaultResponseDto)
  pickupDefault(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('fulfillmentOrderId', new ParseUUIDPipe({ version: '4' }))
    fulfillmentOrderId: string,
  ) {
    return this.service.pickupDefault(
      this.context(actor, 'returns.create', wh),
      fulfillmentOrderId,
    );
  }
  @Post()
  @RequireOrcaAction('returns.create')
  @ApiOperation({
    summary:
      'Request a partial post-delivery return within 7 days; no physical stock effect',
  })
  @ApiCreatedEnvelope(ReturnResultDto)
  request(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Body() body: ReturnRequestDto,
  ) {
    return this.service.request(
      body,
      this.context(actor, 'returns.create', wh),
    );
  }
  @Post(':id/authorize')
  @HttpCode(200)
  @RequireOrcaAction('returns.update')
  @RequireRoles('OPS_DISPATCHER')
  @ApiOperation({
    summary:
      'Authorize request and commit a stable reverse-booking intent; carrier result remains pending',
  })
  @ApiOkEnvelope(ReturnResultDto)
  authorize(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ReturnAuthorizeDto,
  ) {
    return this.service.authorize(
      id,
      body,
      this.context(actor, 'returns.update', wh),
    );
  }
  @Post(':id/cancel')
  @HttpCode(200)
  @RequireOrcaAction('returns.update')
  @RequireRoles('SELLER_OWNER')
  @ApiOperation({
    summary:
      'Seller cancels a request before physical arrival and before a reverse waybill is booked',
  })
  @ApiOkEnvelope(ReturnResultDto)
  cancel(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ReturnCancelDto,
  ) {
    return this.service.cancel(
      id,
      body,
      this.context(actor, 'returns.update', wh),
    );
  }
  @Post(':id/arrival')
  @HttpCode(200)
  @RequireOrcaAction('return_receipt.update')
  @RequireRoles('WAREHOUSE_STAFF')
  @ApiOperation({
    summary:
      'Scan physical return arrival; start QC deadline at server arrival + 48h',
  })
  @ApiOkEnvelope(ReturnResultDto)
  arrive(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ReturnArrivalDto,
  ) {
    return this.service.arrive(
      id,
      body,
      this.context(actor, 'return_receipt.update', wh),
    );
  }
  @Post(':id/lines/:lineId/evidence')
  @HttpCode(200)
  @RequireOrcaAction('return_qc.update')
  @RequireRoles('WAREHOUSE_STAFF')
  @ApiOperation({
    summary: 'Sign checksum-bound private inspection photo upload',
  })
  @ApiOkEnvelope(ReturnEvidenceDto)
  evidence(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('lineId', new ParseUUIDPipe({ version: '4' })) line: string,
    @Body() body: WorkflowEvidenceDto,
  ) {
    return this.service.evidence(
      id,
      line,
      body,
      this.context(actor, 'return_qc.update', wh),
    );
  }
  @Get(':id/lines/:lineId/evidence')
  @RequireOrcaAction('returns.read')
  @ApiOperation({
    summary: 'Read a short-lived private photo URL after live scope validation',
  })
  @ApiOkEnvelope(ReturnDownloadDto)
  download(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('lineId', new ParseUUIDPipe({ version: '4' })) line: string,
  ) {
    return this.service.download(
      id,
      line,
      this.context(actor, 'returns.read', wh),
    );
  }
  @Post(':id/inspection')
  @HttpCode(200)
  @RequireOrcaAction('return_qc.update')
  @RequireRoles('WAREHOUSE_STAFF')
  @ApiOperation({
    summary:
      'Submit actual quantity/classification and verified image; never auto-restock',
  })
  @ApiOkEnvelope(ReturnResultDto)
  inspect(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ReturnInspectDto,
  ) {
    return this.service.inspect(
      id,
      body,
      this.context(actor, 'return_qc.update', wh),
    );
  }
  @Post(':id/review')
  @HttpCode(200)
  @RequireOrcaAction('return_review.update')
  @RequireRoles('WAREHOUSE_MANAGER')
  @ApiOperation({
    summary:
      'Independent Manager approves classification or requests correction',
  })
  @ApiOkEnvelope(ReturnResultDto)
  review(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ReturnReviewDto,
  ) {
    return this.service.review(
      id,
      body,
      this.context(actor, 'return_review.update', wh),
    );
  }
  @Post(':id/stock')
  @HttpCode(200)
  @RequireOrcaAction('inventory.update')
  @RequireRoles('WAREHOUSE_STAFF')
  @ApiOperation({
    summary:
      'Scan and post one original-lot RETURN movement to eligible storage or quarantine',
  })
  @ApiOkEnvelope(ReturnResultDto)
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ReturnStockDto,
  ) {
    return this.stock.confirm(
      id,
      body,
      this.context(actor, 'inventory.update', wh),
    );
  }
}

@ApiTags('returns')
@ApiBearerAuth()
@Controller('v1/returns')
export class ReturnWarehousesController {
  constructor(private readonly service: ReturnWorkflowService) {}

  @Get('warehouses')
  @RequireOrcaAction('returns.read')
  @RequireRoles('SELLER_OWNER')
  @ApiOperation({
    summary:
      'List warehouses where the seller has existing returns or eligible delivered parcels',
  })
  @ApiOkEnvelope(ReturnOriginWarehousesViewDto)
  warehouses(@CurrentUser() actor: AuthPrincipal) {
    return this.service.sellerWarehouses(
      orcaDatabaseContext(actor, 'returns.read'),
    );
  }
}
