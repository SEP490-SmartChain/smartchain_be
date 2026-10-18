import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';

import {
  CurrentUser,
  RequireRoles,
  type AuthPrincipal,
  buildOrcaContext,
} from '@orca/iam';
import {
  InventoryService,
  InventoryStockListQueryDto,
  type InventoryStockLevel,
  type InventoryStockPage,
  type InventoryStockSummary,
  LowStockScanService,
  RunningLowItemResponseDto,
} from '@orca/inventory';

import { requireTenantId } from '../common/http/require-tenant-id';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class InventoryStockLevelDto implements InventoryStockLevel {
  @ApiProperty({
    format: 'uuid',
    description:
      'Lowest stock-position id in the SKU/warehouse group; pagination anchor',
  })
  id!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty() warehouseName!: string;
  @ApiProperty({
    minimum: 0,
    description:
      'Physical units on hand (Total On-Hand = available + reserved)',
  })
  onHandQty!: number;
  @ApiProperty({ minimum: 0 }) reservedQty!: number;
  @ApiProperty({
    minimum: 0,
    description:
      'Physical unreserved units across all positions, including blocked or unmapped stock; not an allocation promise',
  })
  availableQty!: number;
  @ApiProperty({
    format: 'date-time',
    description: 'Latest update time across the stock positions in this group',
  })
  lastSyncedAt!: Date;
}

class InventoryStockSummaryDto implements InventoryStockSummary {
  @ApiProperty({
    minimum: 0,
    description: 'Active, non-deleted SKUs in the catalog',
  })
  totalSkus!: number;
  @ApiProperty({
    minimum: 0,
    description:
      'Unreserved LOT_BIN SELLABLE units in active storage bins/platform warehouses, with eligible lot status and configured outbound shelf life; excludes legacy stock. Allocation also rechecks downtime and capacity.',
  })
  availableUnits!: number;
}

/** SRS Report 3 §3.10.1 (FE-22): View Global Inventory. */
@ApiTags('inventory')
@ApiBearerAuth()
@RequireRoles('SELLER_OWNER', 'SELLER_STAFF')
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'Seller Owner or Seller Staff access is required')
@Controller('v1/inventory/stocks')
export class InventoryStocksController {
  constructor(
    private readonly inventory: InventoryService,
    private readonly lowStockScanService: LowStockScanService,
  ) {}

  @Get('running-low')
  @ApiOperation({
    summary:
      'List SKUs running low on stock with suggested replenishment quantity (BR-56, UC-146)',
  })
  @ApiOkEnvelope(RunningLowItemResponseDto, {
    isArray: true,
    description: 'Running-low inventory alerts and replenishment suggestions',
  })
  runningLow(@CurrentUser() actor: AuthPrincipal) {
    const tenantId = requireTenantId(actor);
    const context = buildOrcaContext(actor, 'inventory.read');
    return this.lowStockScanService.getRunningLowItems(tenantId, context);
  }

  @Get()
  @ApiOperation({ summary: 'List stock levels per SKU and warehouse' })
  @ApiPaginatedEnvelope(
    InventoryStockLevelDto,
    'Stock levels in the authenticated tenant workspace',
  )
  @ApiErrorEnvelope(400, 'Validation failed')
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InventoryStockListQueryDto,
  ): Promise<InventoryStockPage> {
    const tenantId = requireTenantId(actor);
    const context = buildOrcaContext(actor, 'inventory.read', {
      warehouseId: query.warehouseId,
    });
    return this.inventory.listStockLevels(tenantId, query, context);
  }

  @Get('summary')
  @ApiOperation({ summary: 'Summarize catalog SKUs and available stock' })
  @ApiOkEnvelope(InventoryStockSummaryDto, {
    description: 'Inventory KPIs of the authenticated tenant workspace',
  })
  summary(@CurrentUser() actor: AuthPrincipal): Promise<InventoryStockSummary> {
    const tenantId = requireTenantId(actor);
    const context = buildOrcaContext(actor, 'inventory.read');
    return this.inventory.getStockSummary(tenantId, context);
  }
}
