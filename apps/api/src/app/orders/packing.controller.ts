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
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  PackingService,
  PackParcelDto,
  CreateManifestDto,
  SignManifestDto,
  WarehouseOperationView,
  PackingQueueView,
  PackingDetailView,
  HandoverOptionsView,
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
  ) {
    return this.packing.list(
      orcaDatabaseContext(actor, 'packing.read', { warehouseId }),
      cursor,
    );
  }
  @Get('parcels/:id')
  @ApiOkEnvelope(PackingDetailView)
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
  ) {
    return this.packing.detail(
      orcaDatabaseContext(actor, 'packing.read', { warehouseId }),
      id,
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
  ) {
    return this.packing.handoverOptions(
      orcaDatabaseContext(actor, 'handover.read', { warehouseId }),
      shipmentCursor,
      manifestCursor,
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
  ) {
    return this.packing.manifest(
      orcaDatabaseContext(actor, 'handover.create', { warehouseId }),
      input,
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
  ) {
    return this.packing.sign(
      orcaDatabaseContext(actor, 'handover.update', { warehouseId }),
      id,
      input,
    );
  }
}
