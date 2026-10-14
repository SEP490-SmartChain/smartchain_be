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
  ExpiryQueryDto,
  InventoryExpiryService,
  type NearExpiryPosition,
} from '@smartchain/inventory';
import { ApplicationError } from '@smartchain/shared';
import {
  ApiPaginatedEnvelope,
  ApiErrorEnvelope,
} from '../common/openapi/api-envelope.decorator';
class NearExpiryPositionDto implements NearExpiryPosition {
  @ApiProperty() id!: string;
  @ApiProperty() lotId!: string;
  @ApiProperty() warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty() binCode!: string;
  @ApiProperty({ nullable: true }) expiresOn!: string | null;
  @ApiProperty({ nullable: true }) remainingDays!: number | null;
  @ApiProperty() lotStatus!: string;
  @ApiProperty() onHandQty!: number;
  @ApiProperty() reservedQty!: number;
  @ApiProperty() availableQty!: number;
  @ApiProperty() minOutboundDays!: number;
  @ApiProperty() warningDays!: number;
  @ApiProperty() isBlocked!: boolean;
  @ApiProperty() stockVersion!: number;
  @ApiProperty() lotVersion!: number;
}
@ApiTags('inventory')
@ApiBearerAuth()
@Controller('v1/lots')
export class InventoryExpiryController {
  constructor(private readonly expiry: InventoryExpiryService) {}
  @Get('near-expiry')
  @RequireOrcaAction('inventory.read')
  @ApiOperation({
    summary:
      'UC-52: near-expiry saleable and blocked positions; no stock mutation',
  })
  @ApiPaginatedEnvelope(NearExpiryPositionDto, 'Scoped expiry positions')
  @ApiErrorEnvelope(403, 'Seller ownership or live warehouse assignment denied')
  list(@CurrentUser() actor: AuthPrincipal, @Query() query: ExpiryQueryDto) {
    if (
      !actor.roles.some((role) =>
        ['SELLER_OWNER', 'WAREHOUSE_MANAGER'].includes(role),
      )
    )
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'This expiry view is outside your role.',
      });
    return this.expiry.list(
      query,
      orcaDatabaseContext(actor, 'inventory.read', {
        warehouseId: query.warehouseId,
      }),
    );
  }
}
