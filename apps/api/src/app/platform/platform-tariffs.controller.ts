import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  ForbiddenException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { RatingCatalogueService } from '@orca/catalog';
import type { OrcaPlatformRlsContext } from '@orca/db';
import {
  CurrentUser,
  RequireRoles,
  buildOrcaContext,
  type AuthPrincipal,
} from '@orca/iam';
import { TariffCloseDto, TariffListDto, TariffRepository } from '@orca/rating';

@ApiTags('Platform - Freight tariffs')
@ApiBearerAuth()
@RequireRoles('ORCA_ADMIN', 'ORCA_ACCOUNTANT')
// Freight is priced from carrier API quotes (docs/API-DIRECT-FREIGHT-PRICING.md): tariffs are
// read-only history; only closing a version remains so the system CARRIER_API version is selected.
@Controller('v1/platform/tariffs')
export class PlatformTariffsController {
  constructor(
    private readonly tariffs: TariffRepository,
    private readonly catalogue: RatingCatalogueService,
  ) {}
  private context(
    actor: AuthPrincipal,
    action: OrcaPlatformRlsContext['action'],
  ): OrcaPlatformRlsContext {
    const context = buildOrcaContext(actor, action);
    if (context.actorScope !== 'PLATFORM') throw new ForbiddenException();
    return context;
  }
  @Get('services')
  @ApiOperation({
    summary: 'Read service metadata for purchase tariffs; no credentials',
  })
  services(@CurrentUser() actor: AuthPrincipal) {
    return this.catalogue.services(this.context(actor, 'carrier.read'));
  }
  @Get('carriers/:carrierId/zone-codes')
  @ApiOperation({
    summary:
      'Configured zone codes for tariff selection; no carrier credentials',
  })
  zoneCodes(
    @CurrentUser() actor: AuthPrincipal,
    @Param('carrierId', ParseUUIDPipe) carrierId: string,
  ): Promise<string[]> {
    return this.catalogue.zoneCodes(
      this.context(actor, 'carrier.read'),
      carrierId,
    );
  }
  @Get('purchase') listPurchase(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: TariffListDto,
  ) {
    return this.tariffs.listPurchase(
      this.context(actor, 'carrier_purchase.read'),
      query,
    );
  }
  @Get('sell') listSeller(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: TariffListDto,
  ) {
    return this.tariffs.listSeller(this.context(actor, 'tariff.read'), query);
  }
  @Get(':kind/:id')
  read(
    @CurrentUser() actor: AuthPrincipal,
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    if (kind !== 'purchase' && kind !== 'sell') throw new ForbiddenException();
    return this.tariffs.read(
      this.context(
        actor,
        kind === 'purchase' ? 'carrier_purchase.read' : 'tariff.read',
      ),
      kind,
      id,
    );
  }
  @Post(':kind/:id/close')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Schedule an exclusive end without rewriting published prices; permits a successor version',
  })
  close(
    @CurrentUser() actor: AuthPrincipal,
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TariffCloseDto,
  ) {
    if (kind !== 'purchase' && kind !== 'sell') throw new ForbiddenException();
    return this.tariffs.close(
      this.context(
        actor,
        kind === 'purchase' ? 'carrier_purchase.update' : 'tariff.update',
      ),
      kind,
      id,
      dto.expectedVersion,
      dto.expectedEffectiveTo,
      dto.effectiveTo,
    );
  }
}
