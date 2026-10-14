import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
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
  InventoryDigestClaimDto,
  InventoryDigestDeliveryService,
  InventoryDigestOutcomeDto,
} from '@smartchain/inventory';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

class InventoryDigestResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ type: String, format: 'date' }) businessDate!: string;
  @ApiProperty({ enum: ['EMAIL', 'ZALO'] }) channel!: string;
  @ApiProperty() recipient!: string;
  @ApiProperty({ type: Object }) payload!: Record<string, unknown>;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) claimRef!: string | null;
  @ApiProperty() attempts!: number;
}
class InventoryDigestListResponseDto {
  @ApiProperty({ type: [InventoryDigestResponseDto] })
  items!: InventoryDigestResponseDto[];
}

@ApiTags('inventory notifications')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Seller owner scope is required')
@Controller('v1/inventory/notification-digests')
export class InventoryDigestDeliveryController {
  constructor(private readonly delivery: InventoryDigestDeliveryService) {}

  @Get()
  @RequireOrcaAction('stock_notification.read')
  @ApiOperation({ summary: 'List pending seller daily inventory digests' })
  @ApiOkEnvelope(InventoryDigestListResponseDto)
  pending(@CurrentUser() actor: AuthPrincipal) {
    return this.delivery.pending(
      orcaDatabaseContext(actor, 'stock_notification.read'),
    );
  }

  @Post(':id/claim')
  @HttpCode(200)
  @RequireOrcaAction('stock_notification.update')
  @ApiOperation({ summary: 'Claim a pending digest before external delivery' })
  @ApiOkEnvelope(InventoryDigestResponseDto)
  claim(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: InventoryDigestClaimDto,
  ) {
    return this.delivery.claim(
      id,
      input,
      orcaDatabaseContext(actor, 'stock_notification.update'),
    );
  }

  @Post(':id/outcome')
  @HttpCode(200)
  @RequireOrcaAction('stock_notification.update')
  @ApiOperation({
    summary: 'Record the provider outcome for a claimed daily digest',
  })
  @ApiOkEnvelope(InventoryDigestResponseDto)
  outcome(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: InventoryDigestOutcomeDto,
  ) {
    return this.delivery.outcome(
      id,
      input,
      orcaDatabaseContext(actor, 'stock_notification.update'),
    );
  }
}
