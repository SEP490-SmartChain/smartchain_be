import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';

import {
  BulkBinsDto,
  CreateBinDto,
  CreateZoneDto,
  LayoutListDto,
  UpdateBinDto,
  UpdateZoneDto,
  WarehouseLayoutService,
  ZONE_TYPES,
  type LayoutPage,
  type WarehouseBin,
  type WarehouseZone,
} from '@smartchain/catalog';
import {
  CurrentUser,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@smartchain/iam';

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class ZoneResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: ZONE_TYPES }) zoneType!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ format: 'date-time' }) updatedAt!: Date;
}
class BinResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ format: 'uuid' }) zoneId!: string;
  @ApiProperty() code!: string;
  @ApiProperty() barcode!: string;
  @ApiProperty({ description: 'Exact integer grams' }) maxWeightG!: string;
  @ApiProperty({ description: 'Exact decimal cubic metres' })
  maxVolumeM3!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() version!: number;
}
const uuid = () => new ParseUUIDPipe({ version: '4' });

@ApiTags('warehouses')
@ApiBearerAuth()
@ApiErrorEnvelope(400, 'Invalid layout input')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Action or warehouse is outside the current actor scope')
@ApiErrorEnvelope(404, 'Warehouse, zone or bin is not visible')
@ApiErrorEnvelope(
  409,
  'Duplicate code, stale version, occupancy or capacity conflict',
)
@Controller('v1/warehouses/:warehouseId')
export class WarehouseLayoutController {
  constructor(private readonly layout: WarehouseLayoutService) {}

  @Get('zones')
  @RequireOrcaAction('warehouse_layout.read')
  @ApiOperation({ summary: 'List warehouse zones (UC-24)' })
  @ApiPaginatedEnvelope(ZoneResponseDto)
  zones(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', uuid()) warehouseId: string,
    @Query() query: LayoutListDto,
  ): Promise<LayoutPage<WarehouseZone>> {
    return this.layout.listZones(
      orcaDatabaseContext(actor, 'warehouse_layout.read', { warehouseId }),
      warehouseId,
      query,
    );
  }
  @Post('zones')
  @RequireOrcaAction('warehouse_layout.create')
  @ApiOperation({ summary: 'Create a platform warehouse zone (UC-21)' })
  @ApiCreatedEnvelope(ZoneResponseDto)
  createZone(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', uuid()) warehouseId: string,
    @Body() dto: CreateZoneDto,
  ): Promise<WarehouseZone> {
    return this.layout.createZone(
      orcaDatabaseContext(actor, 'warehouse_layout.create', { warehouseId }),
      warehouseId,
      dto,
    );
  }
  @Patch('zones/:id')
  @RequireOrcaAction('warehouse_layout.update')
  @ApiOperation({ summary: 'Update or deactivate a warehouse zone' })
  @ApiOkEnvelope(ZoneResponseDto)
  updateZone(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', uuid()) warehouseId: string,
    @Param('id', uuid()) id: string,
    @Body() dto: UpdateZoneDto,
  ): Promise<WarehouseZone> {
    return this.layout.updateZone(
      orcaDatabaseContext(actor, 'warehouse_layout.update', { warehouseId }),
      warehouseId,
      id,
      dto,
    );
  }
  @Get('bins')
  @RequireOrcaAction('warehouse_layout.read')
  @ApiOperation({ summary: 'List warehouse bins (UC-24)' })
  @ApiPaginatedEnvelope(BinResponseDto)
  bins(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', uuid()) warehouseId: string,
    @Query() query: LayoutListDto,
  ): Promise<LayoutPage<WarehouseBin>> {
    return this.layout.listBins(
      orcaDatabaseContext(actor, 'warehouse_layout.read', { warehouseId }),
      warehouseId,
      query,
    );
  }
  @Post('bins')
  @RequireOrcaAction('warehouse_layout.create')
  @ApiOperation({ summary: 'Create a warehouse bin (UC-22)' })
  @ApiOkEnvelope(BinResponseDto, { isArray: true })
  createBin(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', uuid()) warehouseId: string,
    @Body() dto: CreateBinDto,
  ): Promise<WarehouseBin> {
    return this.layout.createBin(
      orcaDatabaseContext(actor, 'warehouse_layout.create', { warehouseId }),
      warehouseId,
      dto,
    );
  }
  @Post('bins/bulk')
  @HttpCode(HttpStatus.OK)
  @RequireOrcaAction('warehouse_layout.create')
  @ApiOperation({
    summary:
      'Generate up to 200 storage bins; identical retries reuse existing bins (UC-22)',
  })
  @ApiOkEnvelope(BinResponseDto, { isArray: true })
  bulk(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', uuid()) warehouseId: string,
    @Body() dto: BulkBinsDto,
  ): Promise<readonly WarehouseBin[]> {
    return this.layout.bulkBins(
      orcaDatabaseContext(actor, 'warehouse_layout.create', { warehouseId }),
      warehouseId,
      dto,
    );
  }
  @Patch('bins/:id')
  @RequireOrcaAction('warehouse_layout.update')
  @ApiOperation({
    summary: 'Update bin capacity or deactivate an empty bin (UC-23)',
  })
  @ApiOkEnvelope(BinResponseDto)
  updateBin(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', uuid()) warehouseId: string,
    @Param('id', uuid()) id: string,
    @Body() dto: UpdateBinDto,
  ): Promise<WarehouseBin> {
    return this.layout.updateBin(
      orcaDatabaseContext(actor, 'warehouse_layout.update', { warehouseId }),
      warehouseId,
      id,
      dto,
    );
  }
}
