import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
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
  InventoryDetailQueryDto,
  InventoryDetailService,
  InventoryWarehouseShopsQueryDto,
  type InventoryMovement,
  type InventoryPosition,
  type InventoryWarehouseShop,
} from '@orca/inventory';
import { ApplicationError, type CursorPaginatedData } from '@orca/shared';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class InventoryWarehouseShopDto implements InventoryWarehouseShop {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}

class InventoryPositionDto implements InventoryPosition {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) tenantId!: string;
  @ApiProperty() tenantName!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty({ nullable: true }) lotCode!: string | null;
  @ApiProperty({ nullable: true }) binCode!: string | null;
  @ApiProperty({ nullable: true, format: 'date' }) expiresOn!: string | null;
  @ApiProperty({ nullable: true }) lotStatus!: string | null;
  @ApiProperty() stockState!: string;
  @ApiProperty() positionKind!: string;
  @ApiProperty() onHandQty!: number;
  @ApiProperty() reservedQty!: number;
  @ApiProperty({
    description: 'Physical unreserved stock, not a promise of allocation.',
  })
  availableQty!: number;
  @ApiProperty({
    enum: [
      'ELIGIBLE',
      'UNMAPPED',
      'BLOCKED',
      'INACTIVE',
      'SHELF_LIFE',
      'NOT_STORAGE',
    ],
  })
  eligibilityReason!: string;
}
class InventoryMovementDto implements InventoryMovement {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) tenantId!: string;
  @ApiProperty() tenantName!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty({ nullable: true }) lotCode!: string | null;
  @ApiProperty({ nullable: true }) binCode!: string | null;
  @ApiProperty() type!: string;
  @ApiProperty() onHandDelta!: number;
  @ApiProperty() reservedDelta!: number;
  @ApiProperty() onHandAfter!: number;
  @ApiProperty() reservedAfter!: number;
  @ApiProperty() refType!: string;
  @ApiProperty({ format: 'uuid' }) refId!: string;
  @ApiProperty({
    description:
      'Actor identifier or system reference; no user contact details.',
  })
  actorReference!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
}

/** SS-1118 / UC-46–47. Read-only projection, authorized seller or assigned warehouse. */
@ApiTags('inventory')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Actor or warehouse scope denied')
@Controller('v1/inventory')
export class InventoryDetailController {
  constructor(private readonly inventory: InventoryDetailService) {}

  @Get('shops')
  @RequireRoles('WAREHOUSE_MANAGER', 'OPS_DISPATCHER')
  @RequireOrcaAction('inventory.read')
  @ApiOperation({
    summary: 'List shops with inventory in an assigned warehouse',
  })
  @ApiOkEnvelope(InventoryWarehouseShopDto, {
    isArray: true,
    description: 'Shops present in the assigned warehouse',
  })
  @ApiErrorEnvelope(400, 'Invalid warehouseId')
  shops(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InventoryWarehouseShopsQueryDto,
  ): Promise<InventoryWarehouseShop[]> {
    this.requireReader(actor, ['WAREHOUSE_MANAGER', 'OPS_DISPATCHER']);
    return this.inventory.shops(
      query.warehouseId,
      orcaDatabaseContext(actor, 'inventory.read', {
        warehouseId: query.warehouseId,
      }),
    );
  }

  @Get('positions')
  @RequireOrcaAction('inventory.read')
  @ApiOperation({
    summary: 'Inspect inventory by lot, bin, expiry and allocation eligibility',
  })
  @ApiPaginatedEnvelope(
    InventoryPositionDto,
    'Scoped physical inventory positions',
  )
  @ApiErrorEnvelope(400, 'Invalid filters')
  positions(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InventoryDetailQueryDto,
  ): Promise<CursorPaginatedData<InventoryPosition>> {
    this.requireReader(actor, [
      'SELLER_OWNER',
      'SELLER_STAFF',
      'WAREHOUSE_MANAGER',
    ]);
    if (actor.actorScope === 'TENANT' && query.tenantId) {
      throw new BadRequestException('Seller scope cannot filter by tenantId.');
    }
    return this.inventory.positions(
      query,
      orcaDatabaseContext(actor, 'inventory.read', {
        warehouseId: query.warehouseId,
      }),
    );
  }

  @Get('ledger')
  @RequireOrcaAction('inventory.read')
  @ApiOperation({
    summary:
      'Read immutable inventory movements with actor and source evidence',
  })
  @ApiPaginatedEnvelope(
    InventoryMovementDto,
    'Scoped immutable inventory movement ledger',
  )
  @ApiErrorEnvelope(400, 'Invalid filters')
  ledger(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InventoryDetailQueryDto,
  ): Promise<CursorPaginatedData<InventoryMovement>> {
    this.requireReader(actor, [
      'SELLER_OWNER',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
    ]);
    if (actor.actorScope === 'TENANT' && query.tenantId) {
      throw new BadRequestException('Seller scope cannot filter by tenantId.');
    }
    return this.inventory.ledger(
      query,
      orcaDatabaseContext(actor, 'inventory.read', {
        warehouseId: query.warehouseId,
      }),
    );
  }

  /** Narrow the database resource grant to the actors explicitly listed in UC-46/47. */
  private requireReader(
    actor: AuthPrincipal,
    allowed: readonly string[],
  ): void {
    if (!actor.roles.some((role) => allowed.includes(role)))
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'This inventory view is outside your role.',
      });
  }
}
