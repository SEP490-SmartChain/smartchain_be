import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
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
  InventoryDetailQueryDto,
  InventoryDetailService,
  type InventoryMovement,
  type InventoryPosition,
} from '@smartchain/inventory';
import { ApplicationError, type CursorPaginatedData } from '@smartchain/shared';

import {
  ApiErrorEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class InventoryPositionDto implements InventoryPosition {
  @ApiProperty({ format: 'uuid' }) id!: string;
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
