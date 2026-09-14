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

import { CurrentUser, RequireRoles, type AuthPrincipal } from '@smartchain/iam';
import { ApplicationError } from '@smartchain/shared';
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

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class WarehouseResponseDto implements Warehouse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) tenantId!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() address!: string;
  @ApiProperty() provinceCode!: string;
  @ApiProperty() districtCode!: string;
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
@RequireRoles('TENANT_ADMIN')
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'Tenant Admin access is required')
@Controller('v1/warehouses')
export class WarehouseController {
  private getTenantId(actor: AuthPrincipal): string {
    if (actor.tenantId === null) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'A tenant workspace is required.',
        messageKey: 'common.forbidden',
      });
    }
    return actor.tenantId;
  }

  constructor(private readonly warehouseService: WarehouseService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Create a new warehouse' })
  @ApiCreatedEnvelope(WarehouseResponseDto, 'Warehouse created successfully')
  @ApiErrorEnvelope(409, 'Warehouse code already exists')
  @ApiErrorEnvelope(400, 'Invalid request payload')
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() dto: CreateWarehouseDto,
  ): Promise<Warehouse> {
    return this.warehouseService.create(this.getTenantId(actor), dto);
  }

  /**
   * Fix P1 #4: GET list accessible to TENANT_ADMIN and DISPATCHER.
   * SRS Report 3 p.12, FE-15: View Warehouse List.
   */
  @Get()
  @RequireRoles('TENANT_ADMIN', 'DISPATCHER')
  @ApiOperation({ summary: 'List warehouses in the current workspace' })
  @ApiPaginatedEnvelope(
    WarehouseResponseDto,
    'Warehouses in the authenticated tenant workspace',
  )
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: WarehouseListQueryDto,
  ): Promise<WarehousePage> {
    return this.warehouseService.list(this.getTenantId(actor), query);
  }

  @Patch(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Update warehouse information' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkEnvelope(WarehouseResponseDto, {
    description: 'Warehouse updated successfully',
  })
  @ApiErrorEnvelope(404, 'Warehouse not found')
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateWarehouseDto,
  ): Promise<Warehouse> {
    return this.warehouseService.update(this.getTenantId(actor), id, dto);
  }

  @Patch(':id/status')
  @HttpCode(200)
  @ApiOperation({ summary: 'Enable or disable a warehouse operational status' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkEnvelope(WarehouseResponseDto, {
    description: 'Warehouse status changed successfully',
  })
  @ApiErrorEnvelope(404, 'Warehouse not found')
  setStatus(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: SetWarehouseStatusDto,
  ): Promise<Warehouse> {
    return this.warehouseService.setStatus(this.getTenantId(actor), id, dto);
  }
}
