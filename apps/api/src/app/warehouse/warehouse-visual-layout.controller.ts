import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  SaveVisualLayoutDto,
  VisualLayoutResponseDto,
  WarehouseVisualLayoutService,
} from '@orca/catalog';
import {
  CurrentUser,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@Controller('v1/warehouses/:warehouseId/visual-layout')
@ApiTags('warehouses')
@ApiBearerAuth()
@ApiErrorEnvelope(400, 'Invalid schematic layout or foreign zone/bin')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Action or warehouse outside current scope')
@ApiErrorEnvelope(404, 'Warehouse not visible')
@ApiErrorEnvelope(409, 'Stale revision or inactive warehouse')
export class WarehouseVisualLayoutController {
  constructor(private readonly layout: WarehouseVisualLayoutService) {}

  @Get()
  @RequireOrcaAction('warehouse_layout.read')
  @ApiOperation({
    summary: 'Read the shared schematic 3D layout; not live occupancy',
  })
  @ApiOkEnvelope(VisualLayoutResponseDto)
  read(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
  ): Promise<VisualLayoutResponseDto> {
    return this.layout.read(
      orcaDatabaseContext(actor, 'warehouse_layout.read', { warehouseId }),
      warehouseId,
    );
  }

  @Post()
  @HttpCode(200)
  @RequireOrcaAction('warehouse_layout.update')
  @ApiOperation({
    summary: 'Save an immutable layout revision; no inventory movement',
  })
  @ApiOkEnvelope(VisualLayoutResponseDto)
  save(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Body() input: SaveVisualLayoutDto,
  ): Promise<VisualLayoutResponseDto> {
    return this.layout.save(
      orcaDatabaseContext(actor, 'warehouse_layout.update', { warehouseId }),
      warehouseId,
      input,
    );
  }
}
