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
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@smartchain/iam';
import {
  ScheduleWarehouseDowntimeDto,
  type WarehouseDowntime,
  type WarehouseOutstanding,
  CreateWarehouseDto,
  SetWarehouseStatusDto,
  UpdateWarehouseDto,
  WAREHOUSE_STATUSES,
  WarehouseListQueryDto,
  WarehouseService,
  type Warehouse,
  type WarehousePage,
  type WarehouseStatus,
  type WarehouseCalendar,
  WarehouseCalendarQueryDto,
  WarehouseCalendarResponseDto,
  UpdateWarehouseCalendarDto,
} from '@smartchain/catalog';

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class WarehouseResponseDto implements Warehouse {
  @ApiProperty({ enum: ['NORTH', 'CENTRAL', 'SOUTH'] }) region!: string;
  @ApiProperty() timeZone!: string;
  @ApiProperty() cutoffMinute!: number;
  @ApiProperty() operatingStartMinute!: number;
  @ApiProperty() operatingEndMinute!: number;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) tenantId!: string | null;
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

class WarehouseOutstandingResponseDto {
  @ApiProperty() stockUnits!: number;
  @ApiProperty() openTasks!: number;
  @ApiProperty() openWaves!: number;
}
class WarehouseDowntimeResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ format: 'date-time' }) startAt!: Date;
  @ApiProperty({ format: 'date-time' }) endAt!: Date;
  @ApiProperty() reason!: string;
  @ApiProperty({ nullable: true }) operationKey!: string | null;
}
@ApiTags('warehouses')
@ApiBearerAuth()
@ApiErrorEnvelope(400, 'Invalid warehouse operating data or downtime interval')
@ApiErrorEnvelope(404, 'Warehouse not visible')
@ApiErrorEnvelope(409, 'Stale version, outstanding work or conflicting retry')
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'Role or assigned warehouse does not permit this action')
@Controller('v1/warehouses')
export class WarehouseController {
  constructor(private readonly warehouseService: WarehouseService) {}

  @Get(':warehouseId/calendar')
  @ApiOkEnvelope(WarehouseCalendarResponseDto)
  @RequireOrcaAction('warehouse.read')
  @ApiOperation({
    summary:
      'Evaluate business calendar, downtime, capacity and cutoff at an instant (SS-1305)',
  })
  calendar(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query() query: WarehouseCalendarQueryDto,
  ): Promise<WarehouseCalendar> {
    return this.warehouseService.calendar(
      orcaDatabaseContext(actor, 'warehouse.read', { warehouseId: id }),
      id,
      query.at,
    );
  }

  @Patch(':warehouseId/calendar')
  @ApiOkEnvelope(WarehouseCalendarResponseDto)
  @RequireOrcaAction('warehouse.update')
  @ApiOperation({
    summary:
      'Assigned Manager updates working weekdays and closed local dates (SS-1305)',
  })
  updateCalendar(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateWarehouseCalendarDto,
  ): Promise<WarehouseCalendar> {
    return this.warehouseService.updateCalendar(
      orcaDatabaseContext(actor, 'warehouse.update', { warehouseId: id }),
      id,
      dto,
    );
  }

  @Post()
  @RequireOrcaAction('warehouse.create')
  @HttpCode(201)
  @ApiOperation({ summary: 'Create a new warehouse' })
  @ApiCreatedEnvelope(WarehouseResponseDto, 'Warehouse created successfully')
  @ApiErrorEnvelope(409, 'Warehouse code already exists')
  @ApiErrorEnvelope(400, 'Invalid request payload')
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() dto: CreateWarehouseDto,
  ): Promise<Warehouse> {
    return this.warehouseService.create(
      orcaDatabaseContext(actor, 'warehouse.create'),
      dto,
    );
  }

  /** Directory reads use the authenticated actor scope. */
  @Get()
  @RequireOrcaAction('warehouse.read')
  @ApiOperation({ summary: 'List visible ORCA platform warehouses' })
  @ApiPaginatedEnvelope(
    WarehouseResponseDto,
    'ORCA warehouses visible to the authenticated actor',
  )
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: WarehouseListQueryDto,
  ): Promise<WarehousePage> {
    return this.warehouseService.list(
      orcaDatabaseContext(actor, 'warehouse.read'),
      query,
    );
  }

  @Patch(':warehouseId')
  @RequireOrcaAction('warehouse.update')
  @HttpCode(200)
  @ApiOperation({ summary: 'Update warehouse information' })
  @ApiParam({ name: 'warehouseId', format: 'uuid' })
  @ApiOkEnvelope(WarehouseResponseDto, {
    description: 'Warehouse updated successfully',
  })
  @ApiErrorEnvelope(404, 'Warehouse not found')
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateWarehouseDto,
  ): Promise<Warehouse> {
    return this.warehouseService.update(
      orcaDatabaseContext(actor, 'warehouse.update', { warehouseId: id }),
      id,
      dto,
    );
  }

  @Patch(':warehouseId/status')
  @RequireOrcaAction('warehouse_status.update')
  @HttpCode(200)
  @ApiOperation({ summary: 'Enable or disable a warehouse operational status' })
  @ApiParam({ name: 'warehouseId', format: 'uuid' })
  @ApiOkEnvelope(WarehouseResponseDto, {
    description: 'Warehouse status changed successfully',
  })
  @ApiErrorEnvelope(404, 'Warehouse not found')
  setStatus(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: SetWarehouseStatusDto,
  ): Promise<Warehouse> {
    return this.warehouseService.setStatus(
      orcaDatabaseContext(actor, 'warehouse_status.update', {
        warehouseId: id,
      }),
      id,
      dto,
    );
  }

  @Get(':warehouseId/outstanding')
  @RequireOrcaAction('warehouse_status.read')
  @ApiOperation({
    summary: 'Review aggregate outstanding work before deactivation',
  })
  @ApiOkEnvelope(WarehouseOutstandingResponseDto)
  outstanding(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<WarehouseOutstanding> {
    return this.warehouseService.outstanding(
      orcaDatabaseContext(actor, 'warehouse_status.read', { warehouseId: id }),
      id,
    );
  }
  @Get(':warehouseId/downtime')
  @RequireOrcaAction('warehouse_downtime.read')
  @ApiOperation({ summary: 'List downtime and retained affected work (UC-25)' })
  @ApiOkEnvelope(WarehouseDowntimeResponseDto, { isArray: true })
  downtime(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<readonly WarehouseDowntime[]> {
    return this.warehouseService.downtime(
      orcaDatabaseContext(actor, 'warehouse_downtime.read', {
        warehouseId: id,
      }),
      id,
    );
  }
  @Post(':warehouseId/downtime')
  @RequireOrcaAction('warehouse_downtime.create')
  @ApiOperation({
    summary: 'Schedule downtime without cancelling existing tasks (UC-25)',
  })
  @ApiCreatedEnvelope(WarehouseDowntimeResponseDto)
  schedule(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: ScheduleWarehouseDowntimeDto,
  ): Promise<WarehouseDowntime> {
    return this.warehouseService.schedule(
      orcaDatabaseContext(actor, 'warehouse_downtime.create', {
        warehouseId: id,
      }),
      id,
      dto,
    );
  }
}
