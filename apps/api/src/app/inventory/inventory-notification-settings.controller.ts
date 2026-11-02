import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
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
} from '@orca/iam';
import {
  InventoryNotificationSettingDto,
  InventoryNotificationSettingScopeDto,
  InventoryNotificationSettingsService,
  type InventoryNotificationSettingView,
} from '@orca/inventory';
import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

class InventoryNotificationSettingResponseDto
  implements InventoryNotificationSettingView
{
  @ApiPropertyOptional({ nullable: true }) tenantId!: string | null;
  @ApiPropertyOptional({ nullable: true }) warehouseId!: string | null;
  @ApiProperty() version!: number;
  @ApiProperty() expiryEnabled!: boolean;
  @ApiProperty() lowStockEnabled!: boolean;
  @ApiProperty() lowStockAvailable!: boolean;
  @ApiPropertyOptional({ nullable: true }) warningDays!: number | null;
  @ApiProperty() transitDays!: number;
  @ApiProperty() bufferDays!: number;
  @ApiPropertyOptional({ nullable: true }) emailRecipient!: string | null;
  @ApiPropertyOptional({ nullable: true }) zaloRecipient!: string | null;
  @ApiProperty({ type: [String] }) channels!: string[];
  @ApiPropertyOptional({ nullable: true }) updatedAt!: string | null;
}

@ApiTags('inventory notifications')
@ApiBearerAuth()
@ApiErrorEnvelope(
  403,
  'Seller owner or assigned Ops dispatcher scope is required',
)
@Controller('v1/inventory/notification-settings')
export class InventoryNotificationSettingsController {
  constructor(
    private readonly settings: InventoryNotificationSettingsService,
  ) {}

  @Get('sellers')
  @RequireRoles('OPS_DISPATCHER')
  @RequireOrcaAction('stock_notification.read')
  @ApiOperation({
    summary: 'Ops seller choices from stock in an assigned warehouse',
  })
  @ApiOkEnvelope(Object, { isArray: true })
  sellers(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InventoryNotificationSettingScopeDto,
  ) {
    return this.settings.sellers(
      orcaDatabaseContext(actor, 'stock_notification.read', {
        warehouseId: query.warehouseId,
      }),
    );
  }
  @Get()
  @RequireOrcaAction('stock_notification.read')
  @ApiOperation({
    summary: 'Read seller defaults or assigned warehouse overrides',
  })
  @ApiOkEnvelope(InventoryNotificationSettingResponseDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InventoryNotificationSettingScopeDto,
  ) {
    return this.settings.get(
      orcaDatabaseContext(actor, 'stock_notification.read', {
        tenantId: query.tenantId,
        warehouseId: query.warehouseId,
      }),
      query.tenantId,
    );
  }

  @Post()
  @RequireOrcaAction('stock_notification.create')
  @ApiOperation({
    summary: 'Create seller defaults or an assigned warehouse override',
  })
  @ApiCreatedEnvelope(InventoryNotificationSettingResponseDto)
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: InventoryNotificationSettingDto,
  ) {
    return this.settings.create(
      body,
      orcaDatabaseContext(actor, 'stock_notification.create', {
        tenantId: body.tenantId,
        warehouseId: body.warehouseId,
      }),
    );
  }

  @Put()
  @RequireOrcaAction('stock_notification.update')
  @ApiOperation({
    summary: 'Update notification settings with optimistic version check',
  })
  @ApiOkEnvelope(InventoryNotificationSettingResponseDto)
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: InventoryNotificationSettingDto,
  ) {
    return this.settings.update(
      body,
      orcaDatabaseContext(actor, 'stock_notification.update', {
        tenantId: body.tenantId,
        warehouseId: body.warehouseId,
      }),
    );
  }
}

@ApiTags('inventory notifications')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Assigned Ops dispatcher warehouse scope is required')
@Controller('v1/warehouses/:warehouseId/inventory/notification-settings')
export class WarehouseInventoryNotificationSettingsController {
  constructor(
    private readonly settings: InventoryNotificationSettingsService,
  ) {}

  @Get()
  @RequireOrcaAction('stock_notification.read')
  @ApiOperation({
    summary: 'Read the current seller override for an assigned warehouse',
  })
  @ApiOkEnvelope(InventoryNotificationSettingResponseDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Query() query: InventoryNotificationSettingScopeDto,
  ) {
    return this.settings.get(
      orcaDatabaseContext(actor, 'stock_notification.read', {
        tenantId: query.tenantId,
        warehouseId,
      }),
      query.tenantId,
    );
  }

  @Post()
  @RequireOrcaAction('stock_notification.create')
  @ApiOperation({
    summary: 'Create a scoped warehouse override for a seller with stock here',
  })
  @ApiCreatedEnvelope(InventoryNotificationSettingResponseDto)
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Body() body: InventoryNotificationSettingDto,
  ) {
    if (body.warehouseId && body.warehouseId !== warehouseId)
      throw new BadRequestException(
        'Warehouse scope does not match the route.',
      );
    return this.settings.create(
      { ...body, warehouseId },
      orcaDatabaseContext(actor, 'stock_notification.create', {
        tenantId: body.tenantId,
        warehouseId,
      }),
    );
  }

  @Put()
  @RequireOrcaAction('stock_notification.update')
  @ApiOperation({
    summary: 'Update a scoped warehouse override with optimistic version check',
  })
  @ApiOkEnvelope(InventoryNotificationSettingResponseDto)
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Body() body: InventoryNotificationSettingDto,
  ) {
    if (body.warehouseId && body.warehouseId !== warehouseId)
      throw new BadRequestException(
        'Warehouse scope does not match the route.',
      );
    return this.settings.update(
      { ...body, warehouseId },
      orcaDatabaseContext(actor, 'stock_notification.update', {
        tenantId: body.tenantId,
        warehouseId,
      }),
    );
  }
}
