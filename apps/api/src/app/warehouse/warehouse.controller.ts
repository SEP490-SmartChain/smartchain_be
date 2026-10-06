import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';

import {
  CurrentUser,
  RequireRoles,
  type AuthPrincipal,
  buildOrcaContext,
} from '@smartchain/iam';
import {
  CreateWarehouseDto,
  SetWarehouseStatusDto,
  UpdateWarehouseDto,
  WAREHOUSE_STATUSES,
  WarehouseListQueryDto,
  WarehouseService,
  type Warehouse,
  type WarehousePage,
  type WarehouseStatus,
} from '@smartchain/catalog';

import { requireTenantId } from '../common/http/require-tenant-id';
import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class WarehouseResponseDto implements Warehouse {
  @ApiProperty({ format: 'uuid', nullable: true }) tenantId!: string | null;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() address!: string;
  @ApiProperty() provinceCode!: string;
  @ApiProperty({ nullable: true }) districtCode!: string | null;
  @ApiProperty() wardCode!: string;
  @ApiProperty() latitude!: number;
  @ApiProperty() longitude!: number;
  @ApiProperty() dailyCapacity!: number;
  @ApiProperty() priority!: number;
  @ApiProperty({ enum: WAREHOUSE_STATUSES }) status!: WarehouseStatus;
  @ApiProperty({ nullable: true }) contactName!: string | null;
  @ApiProperty({ nullable: true }) contactPhone!: string | null;
  @ApiProperty({ nullable: true }) contactEmail!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time' }) updatedAt!: Date;
}

@ApiTags('warehouses')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication is required')
@Controller('v1/warehouses')
export class WarehouseController {
  constructor(private readonly warehouseService: WarehouseService) {}

  @Post()
  @HttpCode(201)
  @RequireRoles('ORCA_ADMIN')
  @ApiOperation({ summary: 'Create a new warehouse' })
  @ApiCreatedEnvelope(WarehouseResponseDto, 'Warehouse created successfully')
  @ApiErrorEnvelope(403, 'ORCA Admin access is required')
  @ApiErrorEnvelope(409, 'Warehouse code already exists')
  @ApiErrorEnvelope(400, 'Invalid request payload')
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() dto: CreateWarehouseDto,
  ): Promise<Warehouse> {
    const tenantId = actor.tenantId ?? null;
    const context = buildOrcaContext(actor, 'warehouse.create');
    return this.warehouseService.create(tenantId, dto, context);
  }

  /**
   * SRS Report 3 p.12, FE-15: View Warehouse List.
   * Seller reads warehouses available in their workspace.
   */
  @Get()
  @RequireRoles('SELLER_OWNER', 'SELLER_STAFF')
  @ApiOperation({ summary: 'List warehouses in the current workspace' })
  @ApiPaginatedEnvelope(
    WarehouseResponseDto,
    'Warehouses in the authenticated tenant workspace',
  )
  @ApiErrorEnvelope(403, 'Seller Owner or Seller Staff access is required')
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: WarehouseListQueryDto,
  ): Promise<WarehousePage> {
    const tenantId = requireTenantId(actor);
    const context = buildOrcaContext(actor, 'warehouse.read');
    return this.warehouseService.list(tenantId, query, context);
  }

  @Patch(':id')
  @HttpCode(200)
  @RequireRoles('ORCA_ADMIN')
  @ApiOperation({ summary: 'Update warehouse information' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkEnvelope(WarehouseResponseDto, {
    description: 'Warehouse updated successfully',
  })
  @ApiErrorEnvelope(403, 'ORCA Admin access is required')
  @ApiErrorEnvelope(404, 'Warehouse not found')
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateWarehouseDto,
  ): Promise<Warehouse> {
    const tenantId = actor.tenantId ?? null;
    const context = buildOrcaContext(actor, 'warehouse.update', {
      warehouseId: id,
    });
    return this.warehouseService.update(tenantId, id, dto, context);
  }

  @Patch(':id/status')
  @HttpCode(200)
  @RequireRoles('ORCA_ADMIN')
  @ApiOperation({ summary: 'Enable or disable a warehouse operational status' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkEnvelope(WarehouseResponseDto, {
    description: 'Warehouse status changed successfully',
  })
  @ApiErrorEnvelope(403, 'ORCA Admin access is required')
  @ApiErrorEnvelope(404, 'Warehouse not found')
  setStatus(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: SetWarehouseStatusDto,
  ): Promise<Warehouse> {
    const tenantId = actor.tenantId ?? null;
    const context = buildOrcaContext(actor, 'warehouse.update', {
      warehouseId: id,
    });
    return this.warehouseService.setStatus(tenantId, id, dto, context);
  }
}
