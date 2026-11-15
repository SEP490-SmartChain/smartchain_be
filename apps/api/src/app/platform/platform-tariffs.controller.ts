import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  ForbiddenException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { RatingCatalogueService } from '@orca/catalog';
import {
  PurchaseCardSuggestionQueryDto,
  RateProposalService,
} from '@orca/platform';
import type { OrcaPlatformRlsContext } from '@orca/db';
import {
  CurrentUser,
  RequireRoles,
  buildOrcaContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  PurchaseTariffDto,
  RatingPreviewDto,
  RatingService,
  SellerTariffDto,
  TariffListDto,
  TariffRepository,
  TariffRevisionDto,
  TariffCloseDto,
  UpdatePurchaseTariffDto,
  UpdateSellerTariffDto,
} from '@orca/rating';

@ApiTags('Platform - Freight tariffs')
@ApiBearerAuth()
@RequireRoles('ORCA_ADMIN', 'ORCA_ACCOUNTANT')
@Controller('v1/platform/tariffs')
export class PlatformTariffsController {
  constructor(
    private readonly tariffs: TariffRepository,
    private readonly rating: RatingService,
    private readonly catalogue: RatingCatalogueService,
    private readonly proposals: RateProposalService,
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
  @Get('purchase/api-suggestion')
  @ApiOperation({
    summary:
      'Suggest purchase card bands from the newest carrier API prices for a service and zone',
  })
  purchaseSuggestion(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: PurchaseCardSuggestionQueryDto,
  ) {
    return this.proposals.purchaseCardSuggestion(
      this.context(actor, 'carrier_purchase.read'),
      query.serviceId,
      query.zone,
    );
  }
  @Post('purchase') createPurchase(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: PurchaseTariffDto,
  ) {
    return this.tariffs.writePurchase(
      this.context(actor, 'carrier_purchase.create'),
      input,
    );
  }
  @Put('purchase/:id') updatePurchase(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: UpdatePurchaseTariffDto,
  ) {
    return this.tariffs.writePurchase(
      this.context(actor, 'carrier_purchase.update'),
      input,
      id,
      input.expectedVersion,
    );
  }
  @Post('purchase/:id/publish') @HttpCode(200) publishPurchase(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: TariffRevisionDto,
  ) {
    return this.tariffs.publishPurchase(
      this.context(actor, 'carrier_purchase.update'),
      id,
      input.expectedVersion,
    );
  }
  @Get('sell') listSeller(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: TariffListDto,
  ) {
    return this.tariffs.listSeller(this.context(actor, 'tariff.read'), query);
  }
  @Post('sell') createSeller(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: SellerTariffDto,
  ) {
    return this.tariffs.writeSeller(
      this.context(actor, 'tariff.create'),
      input,
    );
  }
  @Put('sell/:id') updateSeller(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: UpdateSellerTariffDto,
  ) {
    return this.tariffs.writeSeller(
      this.context(actor, 'tariff.update'),
      input,
      id,
      input.expectedVersion,
    );
  }
  @Post('sell/:id/publish') @HttpCode(200) publishSeller(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: TariffRevisionDto,
  ) {
    return this.tariffs.publishSeller(
      this.context(actor, 'tariff.update'),
      id,
      input.expectedVersion,
    );
  }
  // Warehouse metadata is currently authorized for Admin, not Accountant. Do not broaden
  // warehouse/account grants just to offer tariff simulation (UC-95 is internal processing).
  @RequireRoles('ORCA_ADMIN')
  @Post('preview')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Simulate 1–3 parcels; no booking, charge posting, or frozen final price',
  })
  preview(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: RatingPreviewDto,
  ) {
    return this.rating.preview(this.context(actor, 'tariff.read'), input);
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
