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
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';

import {
  PackingService,
  PackParcelDto,
  CreateManifestDto,
  SignManifestDto,
  WarehouseOperationView,
  PackingQueueView,
  PackingDetailView,
  HandoverOptionsView,
  PickEvidenceUploadDto,
  PickEvidenceKeyDto,
  RemoveManifestShipmentDto,
  HandoverEvidenceUploadView,
  HandoverEvidenceConfirmedView,
  HandoverEvidenceDownloadView,
} from '@orca/allocation';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  WarehouseQueryScope,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';

import { ApiOkEnvelope } from '../common/openapi/api-envelope.decorator';

@ApiTags('Warehouse packing and handover')
@ApiBearerAuth()
@Controller('v1/warehouse/fulfillment')
@WarehouseQueryScope()
export class PackingController {
  constructor(private readonly packing: PackingService) {}

  @Get('parcels')
  @ApiOkEnvelope(PackingQueueView)
  @ApiQuery({
    name: 'displayContract',
    required: false,
    enum: ['2'],
    description:
      'Include non-financial dispatch hold status (e.g. awaiting seller freight or COD approval).',
  })
  @ApiQuery({ name: 'sellerId', required: false, type: String })
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('packing.read')
  @ApiOperation({
    summary: 'UC-85: operational parcel queue, without financial fields',
  })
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
    return this.packing.list(
      orcaDatabaseContext(actor, 'packing.read', { warehouseId }),
      cursor,
      displayContract === '2',
      sellerId,
    );
  }
  @Get('parcels/:id')
  @ApiOkEnvelope(PackingDetailView)
  @ApiQuery({
    name: 'displayContract',
    required: false,
    enum: ['2'],
    description:
      'Include non-financial dispatch hold status (e.g. awaiting seller freight or COD approval).',
  })
  @ApiQuery({ name: 'sellerId', required: false, type: String })
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('packing.read')
  @ApiOperation({
    summary:
      'UC-85–87: assigned-warehouse packing detail and safe printable label projection',
  })
  detail(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query('displayContract') displayContract?: string,
    @Query('sellerId', new ParseUUIDPipe({ version: '4', optional: true }))
    sellerId?: string,
  ) {
    return this.packing.detail(
      orcaDatabaseContext(actor, 'packing.read', { warehouseId }),
      id,
      displayContract === '2',
      sellerId,
    );
  }
  @Post('parcels/:id/pack')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_STAFF')
  @RequireOrcaAction('packing.create')
  @ApiOperation({
    summary:
      'UC-85–87: verify contents, record measurements/materials and emit package.packed once',
  })
  @ApiOkEnvelope(WarehouseOperationView)
  pack(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: PackParcelDto,
  ) {
    return this.packing.pack(
      orcaDatabaseContext(actor, 'packing.create', { warehouseId }),
      id,
      input,
    );
  }
  @Get('handover')
  @ApiOkEnvelope(HandoverOptionsView)
  @ApiQuery({
    name: 'displayContract',
    required: false,
    enum: ['2'],
    description:
      'Include carrier, account environment, order and parcel labels on ready waybills.',
  })
  @ApiQuery({ name: 'sellerId', required: false, type: String })
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('handover.read')
  @ApiOperation({
    summary:
      'UC-88: confirmed waybills and manifests for this assigned warehouse',
  })
  options(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Query(
      'shipmentCursor',
      new ParseUUIDPipe({ version: '4', optional: true }),
    )
    shipmentCursor?: string,
    @Query(
      'manifestCursor',
      new ParseUUIDPipe({ version: '4', optional: true }),
    )
    manifestCursor?: string,
    @Query('displayContract') displayContract?: string,
    @Query('sellerId', new ParseUUIDPipe({ version: '4', optional: true }))
    sellerId?: string,
  ) {
    return this.packing.handoverOptions(
      orcaDatabaseContext(actor, 'handover.read', { warehouseId }),
      shipmentCursor,
      manifestCursor,
      displayContract === '2',
      sellerId,
    );
  }
  @Post('manifests')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('handover.create')
  @ApiOperation({
    summary:
      'UC-88: create a manifest with confirmed waybills from one carrier account',
  })
  @ApiOkEnvelope(WarehouseOperationView)
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Body() input: CreateManifestDto,
    @Query('sellerId', new ParseUUIDPipe({ version: '4', optional: true }))
    sellerId?: string,
  ) {
    return this.packing.manifest(
      orcaDatabaseContext(actor, 'handover.create', { warehouseId }),
      input,
      sellerId,
    );
  }
  @Post('manifests/:id/sign')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_STAFF')
  @RequireOrcaAction('handover.update')
  @ApiOperation({
    summary:
      'UC-89/90: record physical carrier acknowledgment and freeze signed membership',
  })
  @ApiOkEnvelope(WarehouseOperationView)
  sign(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: SignManifestDto,
    @Query('sellerId', new ParseUUIDPipe({ version: '4', optional: true }))
    sellerId?: string,
  ) {
    return this.packing.sign(
      orcaDatabaseContext(actor, 'handover.update', { warehouseId }),
      id,
      input,
      sellerId,
    );
  }
  @Post('manifests/:id/remove-parcel')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('handover.create')
  @ApiOkEnvelope(WarehouseOperationView)
  @ApiOperation({
    summary:
      'Remove a parcel not physically handed over from an unsigned draft',
  })
  remove(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: RemoveManifestShipmentDto,
    @Query('sellerId', new ParseUUIDPipe({ version: '4', optional: true }))
    sellerId?: string,
  ) {
    return this.packing.removeDraftShipment(
      orcaDatabaseContext(actor, 'handover.create', { warehouseId }),
      id,
      input,
      sellerId,
    );
  }
  @Post('manifests/:id/evidence/presign')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_STAFF')
  @RequireOrcaAction('handover.update')
  @ApiOperation({
    summary: 'Upload a private photograph of the signed handover document',
  })
  @ApiOkEnvelope(HandoverEvidenceUploadView)
  presignEvidence(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: PickEvidenceUploadDto,
    @Query('sellerId', new ParseUUIDPipe({ version: '4', optional: true }))
    sellerId?: string,
  ) {
    return this.packing.presignEvidence(
      orcaDatabaseContext(actor, 'handover.update', { warehouseId }),
      id,
      input,
      sellerId,
    );
  }
  @Post('manifests/:id/evidence/confirm')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_STAFF')
  @RequireOrcaAction('handover.update')
  @ApiOperation({
    summary:
      'Verify the stored photograph bytes, checksum, ownership and current draft',
  })
  @ApiOkEnvelope(HandoverEvidenceConfirmedView)
  confirmEvidence(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: PickEvidenceKeyDto,
    @Query('sellerId', new ParseUUIDPipe({ version: '4', optional: true }))
    sellerId?: string,
  ) {
    return this.packing.confirmEvidence(
      orcaDatabaseContext(actor, 'handover.update', { warehouseId }),
      id,
      input.evidenceKey,
      sellerId,
    );
  }
  @Post('manifests/:id/evidence/download')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('handover.read')
  @ApiOperation({
    summary:
      'Read the attached signed handover photograph in the assigned warehouse',
  })
  @ApiOkEnvelope(HandoverEvidenceDownloadView)
  downloadEvidence(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.packing.downloadEvidence(
      orcaDatabaseContext(actor, 'handover.read', { warehouseId }),
      id,
    );
  }
}
