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
import {
  ApiBearerAuth,
  ApiOperation,
  ApiPropertyOptional,
  ApiProperty,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  WarehouseQueryScope,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  PickingService,
  PickWaveRequestService,
  PickWaveDto,
  PickWavePreviewDto,
  PickScanDto,
  PickShortDto,
  PickReplacementDto,
  PickEvidenceUploadDto,
  PickEvidenceKeyDto,
} from '@orca/allocation';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiAcceptedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class EvidenceUploadView {
  @ApiProperty() evidenceKey!: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) upload!: Record<
    string,
    unknown
  >;
}
class EvidenceConfirmedView {
  @ApiProperty() evidenceKey!: string;
  @ApiProperty() verified!: boolean;
}
class EvidenceDownloadView {
  @ApiProperty() downloadUrl!: string;
  @ApiProperty() expiresInSeconds!: number;
}
class PickResultDto {
  @ApiPropertyOptional() requestId?: string;
  @ApiPropertyOptional({ nullable: true }) errorCode?: string | null;
  @ApiPropertyOptional() waveId?: string;
  @ApiPropertyOptional() lineId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) fulfillmentOrderId?: string;
  @ApiPropertyOptional({ enum: ['PICKING', 'PICKED'] }) fulfillmentStatus?:
    | 'PICKING'
    | 'PICKED';
  @ApiPropertyOptional() status?: string;
  @ApiPropertyOptional() version?: number;
  @ApiPropertyOptional() pickedQty?: number;
  @ApiPropertyOptional() remainingQty?: number;
  @ApiPropertyOptional() shortageId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) confirmationId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) spotCountId?: string;
  @ApiPropertyOptional({ type: [String] }) replacementLineIds?: string[];
}
class PickRequestResultDto {
  @ApiProperty({ format: 'uuid' }) requestId!: string;
  @ApiProperty({ enum: ['PROCESSING', 'COMPLETED', 'FAILED'] }) status!: string;
  @ApiProperty({ nullable: true, format: 'uuid' }) waveId!: string | null;
  @ApiProperty({ nullable: true }) errorCode!: string | null;
}
class PickWaveViewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() waveCode!: string;
  @ApiPropertyOptional({
    description: 'Warehouse wave reference for displayContract=2',
    example: 'PICK-HN-BD-20261130-003',
  })
  displayCode?: string;
  @ApiProperty({ format: 'date-time' }) cutoffAt!: string;
  @ApiProperty({
    enum: ['PLANNED', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'EXCEPTION'],
  })
  status!: string;
  @ApiProperty({ nullable: true, format: 'uuid' }) assignedToPlatformUserId!:
    | string
    | null;
  @ApiProperty() version!: number;
}
class PickWaveListDto {
  @ApiProperty({ type: [PickWaveViewDto] }) items!: PickWaveViewDto[];
  @ApiProperty({ nullable: true, format: 'uuid' }) nextCursor!: string | null;
}
class PickWavePreviewViewDto {
  @ApiProperty() parcelLimit!: number;
  @ApiProperty() proposedParcels!: number;
  @ApiProperty() proposedOrders!: number;
  @ApiProperty() proposedLines!: number;
  @ApiProperty() firstParcelTooLarge!: boolean;
  @ApiProperty() candidateScanLimitReached!: boolean;
}
class PickBacklogLineDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() orderCode!: string;
  @ApiProperty({ minimum: 1 }) parcelNo!: number;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() binCode!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty() remainingQty!: number;
  @ApiProperty({ enum: ['READY', 'RESERVATION_REQUIRED'] })
  eligibility!: string;
}
class PickBacklogDto {
  @ApiProperty({ type: [PickBacklogLineDto] }) lines!: PickBacklogLineDto[];
  @ApiProperty({ nullable: true, format: 'uuid' }) nextCursor!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  pageTotals!: Record<string, number>;
}
class PickLineViewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty() orderCode!: string;
  @ApiProperty({ minimum: 1 }) parcelNo!: number;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() binCode!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty() pickedQty!: number;
  @ApiProperty() remainingQty!: number;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description:
      'Open PICK_SHORT id, aggregateId and observed evidence; no blind expected quantity',
  })
  shortage!: Record<string, unknown> | null;
  @ApiPropertyOptional({
    description:
      'Present and true only when includeBookingFailure=1 and the parcel is PACKED_AWAITING_LABEL with a latest FAILED outbound booking and no active outbound shipment',
  })
  bookingFailed?: boolean;
}
class OutboundSellerViewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}
class PickDetailDto {
  @ApiProperty({ nullable: true, format: 'uuid' }) nextCursor!: string | null;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() waveCode!: string;
  @ApiPropertyOptional({
    description: 'Warehouse wave reference for displayContract=2',
    example: 'PICK-HN-BD-20261130-003',
  })
  displayCode?: string;
  @ApiProperty() status!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) assigneeId!: string | null;
  @ApiProperty({ type: [PickLineViewDto] }) lines!: PickLineViewDto[];
}
@Controller('v1/warehouse-ops')
@WarehouseQueryScope()
@ApiTags('picking')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Live assigned warehouse role is required')
export class PickingController {
  constructor(
    private readonly picking: PickingService,
    private readonly requests: PickWaveRequestService,
  ) {}
  @Get('sellers')
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('execution.read')
  @ApiOperation({
    summary:
      'Active outbound/inventory sellers in the assigned warehouse (id and name only)',
  })
  @ApiOkEnvelope(OutboundSellerViewDto, { isArray: true })
  sellers(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
  ) {
    return this.picking.sellers(
      orcaDatabaseContext(actor, 'execution.read', { warehouseId }),
    );
  }
  @Get('waves')
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('execution.read')
  @ApiOperation({ summary: 'UC-80/81: scoped pick waves; no monetary fields' })
  @ApiQuery({ name: 'displayContract', required: false, enum: ['2'] })
  @ApiQuery({ name: 'sellerId', required: false, type: String })
  @ApiOkEnvelope(PickWaveListDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Query('cursor', new ParseUUIDPipe({ version: '4', optional: true }))
    cursor?: string,
    @Query('displayContract') displayContract?: string,
    @Query('sellerId', new ParseUUIDPipe({ version: '4', optional: true }))
    sellerId?: string,
  ) {
    return this.picking.list(
      orcaDatabaseContext(actor, 'execution.read', { warehouseId }),
      cursor,
      displayContract === '2',
      sellerId,
    );
  }
  @Post('waves/preview')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('execution.read')
  @ApiOperation({
    summary:
      'Read-only wave capacity estimate; creation revalidates reservations and parent eligibility',
  })
  @ApiOkEnvelope(PickWavePreviewViewDto)
  preview(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Body() input: PickWavePreviewDto,
  ) {
    return this.picking.previewWave(
      input,
      orcaDatabaseContext(actor, 'execution.read', { warehouseId }),
    );
  }
  @Get('backlog')
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('execution.read')
  @ApiOperation({
    summary:
      'Read-only paginated pick backlog; no reservation or assignment side effects',
  })
  @ApiQuery({ name: 'sellerId', required: false, type: String })
  @ApiOkEnvelope(PickBacklogDto)
  backlog(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Query('cursor', new ParseUUIDPipe({ version: '4', optional: true }))
    cursor?: string,
    @Query('sellerId', new ParseUUIDPipe({ version: '4', optional: true }))
    sellerId?: string,
  ) {
    return this.picking.backlog(
      orcaDatabaseContext(actor, 'execution.read', { warehouseId }),
      cursor,
      sellerId,
    );
  }
  @Get('waves/:id')
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('execution.read')
  @ApiOperation({
    summary:
      'UC-81/82: bin-ordered operational pick list for the assigned picker',
  })
  @ApiQuery({ name: 'displayContract', required: false, enum: ['2'] })
  @ApiQuery({ name: 'sellerId', required: false, type: String })
  @ApiQuery({ name: 'includeBookingFailure', required: false, enum: ['1'] })
  @ApiOkEnvelope(PickDetailDto)
  lines(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query('cursor', new ParseUUIDPipe({ version: '4', optional: true }))
    cursor?: string,
    @Query('scanContract') scanContract?: string,
    @Query('displayContract') displayContract?: string,
    @Query('sellerId', new ParseUUIDPipe({ version: '4', optional: true }))
    sellerId?: string,
    @Query('includeBookingFailure') includeBookingFailure?: string,
  ) {
    const context = orcaDatabaseContext(actor, 'execution.read', {
      warehouseId,
    });
    return this.picking.lines(
      id,
      context,
      cursor,
      scanContract === '2',
      displayContract === '2',
      sellerId,
      includeBookingFailure === '1',
    );
  }
  @Post('waves')
  @HttpCode(202)
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('execution.create')
  @ApiOperation({
    summary: 'UC-80/81: create and assign an idempotent warehouse/cut-off wave',
  })
  @ApiAcceptedEnvelope(
    PickRequestResultDto,
    'Durable q.pick.wave request; poll wave-requests/:id for completion',
  )
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Body() input: PickWaveDto,
  ) {
    return this.requests.request(
      input,
      orcaDatabaseContext(actor, 'execution.create', { warehouseId }),
    );
  }
  @Get('wave-requests/:id')
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('execution.read')
  @ApiOperation({
    summary: 'Read the committed q.pick.wave processing reference',
  })
  @ApiOkEnvelope(PickRequestResultDto)
  requestStatus(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.requests.status(
      id,
      orcaDatabaseContext(actor, 'execution.read', { warehouseId }),
    );
  }
  @Post('pick-lines/:id/confirm')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_STAFF')
  @RequireOrcaAction('inventory.update')
  @ApiOperation({
    summary:
      'UC-82: confirm exact bin/SKU/lot and consume once per clientScanId',
  })
  @ApiOkEnvelope(PickResultDto)
  @ApiErrorEnvelope(
    422,
    'PICK.WRONG_BIN, PICK.WRONG_SKU, PICK.WRONG_LOT or PICK.OVER_PICK',
  )
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: PickScanDto,
  ) {
    return this.picking.confirm(
      id,
      input,
      orcaDatabaseContext(actor, 'inventory.update', { warehouseId }),
    );
  }
  @Post('pick-lines/:id/evidence/presign')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_STAFF')
  @RequireOrcaAction('inventory.update')
  @ApiOperation({
    summary:
      'Create a checksum-bound private image upload for the assigned pick line',
  })
  @ApiOkEnvelope(EvidenceUploadView)
  presignEvidence(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: PickEvidenceUploadDto,
  ) {
    return this.picking.presignEvidence(
      id,
      input,
      orcaDatabaseContext(actor, 'inventory.update', { warehouseId }),
    );
  }

  @Post('pick-lines/:id/evidence/confirm')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_STAFF')
  @RequireOrcaAction('inventory.update')
  @ApiOperation({
    summary: 'Verify stored image bytes for an assigned pick line',
  })
  @ApiOkEnvelope(EvidenceConfirmedView)
  confirmEvidence(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: PickEvidenceKeyDto,
  ) {
    return this.picking.confirmEvidence(
      id,
      input.evidenceKey,
      orcaDatabaseContext(actor, 'inventory.update', { warehouseId }),
    );
  }

  @Post('pick-lines/:id/evidence/download')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER')
  @RequireOrcaAction('execution.read')
  @ApiOperation({
    summary:
      'Read a private image already attached to an authorized pick shortage',
  })
  @ApiOkEnvelope(EvidenceDownloadView)
  downloadEvidence(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: PickEvidenceKeyDto,
  ) {
    return this.picking.downloadEvidence(
      id,
      input.evidenceKey,
      orcaDatabaseContext(actor, 'execution.read', { warehouseId }),
    );
  }

  @Post('pick-lines/:id/shortages')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_STAFF')
  @RequireOrcaAction('inventory.update')
  @ApiOperation({
    summary:
      'UC-83: evidence PICK_SHORT, preserve picks and request blind spot count',
  })
  @ApiOkEnvelope(PickResultDto)
  short(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: PickShortDto,
  ) {
    return this.picking.short(
      id,
      input,
      orcaDatabaseContext(actor, 'inventory.update', { warehouseId }),
    );
  }
  @Post('pick-shortages/:id/replacement')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('execution.update')
  @ApiOperation({
    summary:
      'UC-84: Manager approves FEFO replacement of only the unpicked remainder',
  })
  @ApiOkEnvelope(PickResultDto)
  replace(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: PickReplacementDto,
  ) {
    return this.picking.replace(
      id,
      input,
      orcaDatabaseContext(actor, 'execution.update', { warehouseId }),
    );
  }
}
