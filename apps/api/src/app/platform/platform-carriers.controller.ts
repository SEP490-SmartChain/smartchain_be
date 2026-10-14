import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CarrierCatalogAdminService,
  CarrierDetailResponseDto,
  CarrierListQueryDto,
  CarrierManagementService,
  CarrierServiceDto,
  CarrierSummaryResponseDto,
  CarrierZoneCodeResponseDto,
  CarrierZoneListQueryDto,
  CarrierZoneResponseDto,
  CreateCarrierDto,
  CreateCarrierServiceDto,
  CreateCarrierZoneDto,
  UpdateCarrierDto,
  UpdateCarrierServiceDto,
  UpdateCarrierZoneDto,
} from '@smartchain/catalog';
import type { OrcaPlatformRlsContext } from '@smartchain/db';
import {
  CurrentUser,
  RequireRoles,
  buildOrcaContext,
  type AuthPrincipal,
} from '@smartchain/iam';
import type { CursorPaginatedData } from '@smartchain/shared';

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('Platform - Carriers')
@ApiBearerAuth()
@RequireRoles('ORCA_ADMIN')
@ApiErrorEnvelope(400, 'Validation failed')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Requires ORCA_ADMIN role')
@Controller('v1/platform/carriers')
export class PlatformCarriersController {
  constructor(
    private readonly carrierService: CarrierManagementService,
    private readonly catalogAdmin: CarrierCatalogAdminService,
  ) {}

  private context(actor: AuthPrincipal): OrcaPlatformRlsContext {
    const context = buildOrcaContext(actor, 'carrier.update');
    if (context.actorScope !== 'PLATFORM') throw new ForbiddenException();
    return context;
  }

  @Get()
  @ApiOperation({
    summary:
      'List all global 3PL carriers with cursor pagination, search, and active status filter',
  })
  @ApiPaginatedEnvelope(CarrierSummaryResponseDto, 'Paginated list of carriers')
  async listCarriers(
    @Query() query: CarrierListQueryDto,
  ): Promise<CursorPaginatedData<CarrierSummaryResponseDto>> {
    return this.carrierService.listCarriers(query);
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'Get detailed carrier information including endpoints and shipping services',
  })
  @ApiOkEnvelope(CarrierDetailResponseDto, {
    description: 'Detailed carrier configuration',
  })
  @ApiErrorEnvelope(400, 'Invalid UUID parameter')
  @ApiErrorEnvelope(404, 'Carrier not found')
  async getCarrierById(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CarrierDetailResponseDto> {
    return this.carrierService.getCarrierById(id);
  }

  @Post()
  @ApiOperation({
    summary:
      'Create a carrier catalogue entry (inactive; creates no adapter or credential)',
  })
  @ApiCreatedEnvelope(CarrierDetailResponseDto)
  @ApiErrorEnvelope(409, 'CATALOG.CARRIER_CODE_DUPLICATE')
  createCarrier(
    @CurrentUser() actor: AuthPrincipal,
    @Body() dto: CreateCarrierDto,
  ): Promise<CarrierDetailResponseDto> {
    return this.catalogAdmin.createCarrier(this.context(actor), dto);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Rename or enable/disable a carrier (code is immutable)',
  })
  @ApiOkEnvelope(CarrierDetailResponseDto)
  @ApiErrorEnvelope(404, 'Carrier not found')
  @ApiErrorEnvelope(409, 'CATALOG.CARRIER_STALE_UPDATE')
  updateCarrier(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCarrierDto,
  ): Promise<CarrierDetailResponseDto> {
    return this.catalogAdmin.updateCarrier(this.context(actor), id, dto);
  }

  @Post(':id/services')
  @ApiOperation({ summary: 'Create a shipping service for a carrier' })
  @ApiCreatedEnvelope(CarrierServiceDto)
  @ApiErrorEnvelope(404, 'Carrier not found')
  @ApiErrorEnvelope(409, 'CATALOG.SERVICE_CODE_DUPLICATE')
  createService(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCarrierServiceDto,
  ): Promise<CarrierServiceDto> {
    return this.catalogAdmin.createService(this.context(actor), id, dto);
  }

  @Patch(':id/services/:serviceId')
  @ApiOperation({
    summary: 'Edit or enable/disable a shipping service (code is immutable)',
  })
  @ApiOkEnvelope(CarrierServiceDto)
  @ApiErrorEnvelope(404, 'Carrier or service not found')
  @ApiErrorEnvelope(
    409,
    'CATALOG.SERVICE_STALE_UPDATE or CATALOG.SERVICE_IN_USE',
  )
  updateService(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('serviceId', ParseUUIDPipe) serviceId: string,
    @Body() dto: UpdateCarrierServiceDto,
  ): Promise<CarrierServiceDto> {
    return this.catalogAdmin.updateService(
      this.context(actor),
      id,
      serviceId,
      dto,
    );
  }

  @Get(':id/zone-codes')
  @ApiOperation({
    summary:
      'Zone codes configured for the carrier; rate cards select from these',
  })
  @ApiOkEnvelope(CarrierZoneCodeResponseDto, { isArray: true })
  @ApiErrorEnvelope(404, 'Carrier not found')
  listZoneCodes(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CarrierZoneCodeResponseDto[]> {
    return this.catalogAdmin.listZoneCodes(id);
  }

  @Get(':id/zones')
  @ApiOperation({
    summary: 'List province-to-province zone routes of a carrier',
  })
  @ApiPaginatedEnvelope(CarrierZoneResponseDto)
  @ApiErrorEnvelope(404, 'Carrier not found')
  listZones(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: CarrierZoneListQueryDto,
  ): Promise<CursorPaginatedData<CarrierZoneResponseDto>> {
    return this.catalogAdmin.listZones(id, query);
  }

  @Post(':id/zones')
  @ApiOperation({ summary: 'Add a zone route (province codes must exist)' })
  @ApiCreatedEnvelope(CarrierZoneResponseDto)
  @ApiErrorEnvelope(404, 'Carrier not found')
  @ApiErrorEnvelope(409, 'CATALOG.ZONE_ROUTE_DUPLICATE')
  @ApiErrorEnvelope(422, 'CATALOG.PROVINCE_NOT_FOUND')
  createZone(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCarrierZoneDto,
  ): Promise<CarrierZoneResponseDto> {
    return this.catalogAdmin.createZone(this.context(actor), id, dto);
  }

  @Patch(':id/zones/:zoneId')
  @ApiOperation({ summary: 'Change the zone code or ETA of a route' })
  @ApiOkEnvelope(CarrierZoneResponseDto)
  @ApiErrorEnvelope(404, 'Carrier or zone route not found')
  @ApiErrorEnvelope(409, 'CATALOG.ZONE_STALE_UPDATE or CATALOG.ZONE_IN_USE')
  updateZone(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
    @Body() dto: UpdateCarrierZoneDto,
  ): Promise<CarrierZoneResponseDto> {
    return this.catalogAdmin.updateZone(this.context(actor), id, zoneId, dto);
  }

  @Delete(':id/zones/:zoneId')
  @ApiOperation({
    summary: 'Remove a zone route; blocked while rate cards use its last code',
  })
  @ApiOkEnvelope(Object, { description: 'data is null' })
  @ApiErrorEnvelope(404, 'Carrier or zone route not found')
  @ApiErrorEnvelope(409, 'CATALOG.ZONE_IN_USE')
  deleteZone(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
  ): Promise<null> {
    return this.catalogAdmin.deleteZone(this.context(actor), id, zoneId);
  }
}
