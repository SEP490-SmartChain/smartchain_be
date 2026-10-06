import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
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
  type AuthPrincipal,
  buildOrcaContext,
} from '@smartchain/iam';
import {
  InventoryReservationListQueryDto,
  InventoryReservationService,
  type ActiveReservation,
  type ActiveReservationPage,
  type ReleaseReservationsResult,
  type ReleasedReservation,
  type ReservationSummary,
} from '@smartchain/inventory';

import { requireTenantId } from '../common/http/require-tenant-id';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class ActiveReservationDto implements ActiveReservation {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty({ description: 'Source order code of the parent order' })
  parentOrderCode!: string;
  @ApiProperty({
    minimum: 1,
    description: 'Displayed as <parentOrderCode>-<sequenceNo>',
  })
  fulfillmentSequenceNo!: number;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseCode!: string;
  @ApiProperty() warehouseName!: string;
  @ApiProperty({ minimum: 1 }) qty!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time' }) expiresAt!: Date;
  @ApiProperty({
    minimum: 0,
    description:
      'Seconds until expiry at response time; clients count down from this',
  })
  ttlRemainingSeconds!: number;
}

class ReservationSummaryDto implements ReservationSummary {
  @ApiProperty({ minimum: 0, description: 'Active, unexpired reservations' })
  activeReservations!: number;
}

class ReleasedReservationDto implements ReleasedReservation {
  @ApiProperty({ format: 'uuid' }) reservationId!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ minimum: 1 }) qty!: number;
  @ApiProperty({ minimum: 0 }) onHandQtyAfter!: number;
  @ApiProperty({ minimum: 0 }) reservedQtyAfter!: number;
  @ApiProperty({ minimum: 0 }) availableQtyAfter!: number;
}

class ReleaseReservationsResultDto implements ReleaseReservationsResult {
  @ApiProperty({ format: 'uuid' }) fulfillmentOrderId!: string;
  @ApiProperty({ type: [ReleasedReservationDto] })
  releasedReservations!: ReleasedReservationDto[];
}

/**
 * SRS Report 3 §3.10.2: View Active Reservation + Release thủ công.
 * Intentionally closed after ORCA cutover: D8 v3 has no approved reservation
 * view/release action (FE capability is still PROPOSED). No role metadata here,
 * so AuthGuard denies every principal by default. Do not map this route to an
 * unrelated stock/order grant merely to restore access. Release in particular
 * must not open to sellers: RLS denies seller writes to `inventory`.
 */
@ApiTags('inventory')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'No approved ORCA action for this route yet')
@Controller('v1/inventory')
export class InventoryReservationsController {
  constructor(private readonly reservations: InventoryReservationService) {}

  @Get('reservations')
  @ApiOperation({ summary: 'List active, unexpired stock reservations' })
  @ApiPaginatedEnvelope(
    ActiveReservationDto,
    'Active reservations of the authenticated tenant, soonest to expire first',
  )
  @ApiErrorEnvelope(400, 'Validation failed')
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InventoryReservationListQueryDto,
  ): Promise<ActiveReservationPage> {
    const tenantId = requireTenantId(actor);
    const context = buildOrcaContext(actor, 'inventory.read');
    return this.reservations.listActiveReservations(tenantId, query, context);
  }

  @Get('reservations/summary')
  @ApiOperation({ summary: 'Count active, unexpired stock reservations' })
  @ApiOkEnvelope(ReservationSummaryDto, {
    description: 'Active reservation count of the authenticated tenant',
  })
  summary(@CurrentUser() actor: AuthPrincipal): Promise<ReservationSummary> {
    const tenantId = requireTenantId(actor);
    const context = buildOrcaContext(actor, 'inventory.read');
    return this.reservations.getReservationSummary(tenantId, context);
  }

  @Post('fulfillment-orders/:fulfillmentOrderId/reservations/release')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Release every active reservation held by a fulfillment order',
  })
  @ApiParam({ name: 'fulfillmentOrderId', format: 'uuid' })
  @ApiOkEnvelope(ReleaseReservationsResultDto, {
    description: 'Reservations released; reserved stock returned to available',
  })
  @ApiErrorEnvelope(400, 'fulfillmentOrderId is not a UUID')
  @ApiErrorEnvelope(
    404,
    'No reservation exists for this fulfillment order in the workspace',
  )
  @ApiErrorEnvelope(
    409,
    'The reservations have already expired or been converted',
  )
  release(
    @CurrentUser() actor: AuthPrincipal,
    @Param('fulfillmentOrderId', new ParseUUIDPipe({ version: '4' }))
    fulfillmentOrderId: string,
  ): Promise<ReleaseReservationsResult> {
    return this.reservations.releaseFulfillmentOrderReservations(
      {
        tenantId: requireTenantId(actor),
        fulfillmentOrderId,
        actorUserId: actor.userId,
      },
      buildOrcaContext(actor, 'inventory.update'),
    );
  }
}
