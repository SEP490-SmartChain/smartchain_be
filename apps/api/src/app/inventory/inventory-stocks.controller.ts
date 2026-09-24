import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser, RequireRoles, type AuthPrincipal } from '@smartchain/iam';
import {
  InventoryService,
  InventoryStockListQueryDto,
  type InventoryStockLevel,
  type InventoryStockPage,
  type InventoryStockSummary,
} from '@smartchain/inventory';

import { requireTenantId } from '../common/http/require-tenant-id';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class InventoryStockLevelDto implements InventoryStockLevel {
  @ApiProperty({ format: 'uuid' }) id!: string;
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
  @ApiProperty({ minimum: 0 }) availableQty!: number;
  @ApiProperty({
    format: 'date-time',
    description: 'Last time this stock row changed',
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
    description: 'Available units of active SKUs held in ACTIVE warehouses',
  })
  availableUnits!: number;
}

/** SRS Report 3 §3.10.1 (FE-22): View Global Inventory. */
@ApiTags('inventory')
@ApiBearerAuth()
@RequireRoles('TENANT_ADMIN', 'DISPATCHER')
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'Tenant Admin or Dispatcher access is required')
@Controller('v1/inventory/stocks')
export class InventoryStocksController {
  constructor(private readonly inventory: InventoryService) {}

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
    return this.inventory.listStockLevels(requireTenantId(actor), query);
  }

  @Get('summary')
  @ApiOperation({ summary: 'Summarize catalog SKUs and available stock' })
  @ApiOkEnvelope(InventoryStockSummaryDto, {
    description: 'Inventory KPIs of the authenticated tenant workspace',
  })
  summary(@CurrentUser() actor: AuthPrincipal): Promise<InventoryStockSummary> {
    return this.inventory.getStockSummary(requireTenantId(actor));
  }
}
