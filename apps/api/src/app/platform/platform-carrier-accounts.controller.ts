import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  HttpCode,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import {
  CarrierAccountService,
  CarrierAccountListQueryDto,
  CreateCarrierAccountDto,
  UpdateCarrierAccountDto,
  CarrierAccountResponseDto,
  CarrierAccountTestResponseDto,
  CarrierAccountWarehouseResponseDto,
  type CarrierAccountView,
  type CarrierAccountPage,
  type CarrierAccountWarehousePage,
} from '@smartchain/catalog';
import {
  CurrentUser,
  RequireRoles,
  buildOrcaContext,
  type AuthPrincipal,
} from '@smartchain/iam';
import type { OrcaPlatformRlsContext } from '@smartchain/db';
import { ForbiddenException } from '@nestjs/common';
import {
  ApiOkEnvelope,
  ApiCreatedEnvelope,
  ApiPaginatedEnvelope,
  ApiErrorEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('Platform - Carrier Accounts')
@ApiBearerAuth()
@RequireRoles('ORCA_ADMIN')
@ApiErrorEnvelope(400, 'Invalid carrier account input')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'ORCA_ADMIN required')
@ApiErrorEnvelope(404, 'Carrier account or reference not found')
@ApiErrorEnvelope(409, 'Duplicate account or stale update')
@ApiErrorEnvelope(422, 'Carrier connection test rejected the credentials')
@Controller('v1/platform/carrier-accounts')
export class PlatformCarrierAccountsController {
  constructor(private readonly service: CarrierAccountService) {}
  private context(actor: AuthPrincipal): OrcaPlatformRlsContext {
    const context = buildOrcaContext(actor, 'carrier.read');
    if (context.actorScope !== 'PLATFORM') throw new ForbiddenException();
    return context;
  }
  @Get()
  @ApiOperation({
    summary: 'List platform carrier accounts with masked credentials',
  })
  @ApiPaginatedEnvelope(CarrierAccountResponseDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: CarrierAccountListQueryDto,
  ): Promise<CarrierAccountPage> {
    return this.service.list(this.context(actor), query);
  }
  @Get('warehouses')
  @ApiOperation({
    summary: 'List platform warehouses for carrier account configuration',
  })
  @ApiPaginatedEnvelope(CarrierAccountWarehouseResponseDto)
  warehouses(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: CarrierAccountListQueryDto,
  ): Promise<CarrierAccountWarehousePage> {
    return this.service.warehouses(this.context(actor), query);
  }
  @Post()
  @ApiOperation({
    summary: 'Verify and create an ORCA carrier account by warehouse',
  })
  @ApiCreatedEnvelope(CarrierAccountResponseDto)
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() dto: CreateCarrierAccountDto,
  ): Promise<CarrierAccountView> {
    return this.service.create(this.context(actor), dto);
  }
  @Patch(':id')
  @ApiOperation({
    summary: 'Update carrier account mapping or verified credentials',
  })
  @ApiOkEnvelope(CarrierAccountResponseDto)
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCarrierAccountDto,
  ): Promise<CarrierAccountView> {
    return this.service.update(this.context(actor), id, dto);
  }
  @Post(':id/test')
  @HttpCode(200)
  @ApiOperation({ summary: 'Test carrier connectivity and record its health' })
  @ApiOkEnvelope(CarrierAccountTestResponseDto)
  test(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CarrierAccountTestResponseDto> {
    return this.service.test(this.context(actor), id);
  }
  @Post(':id/revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke a platform carrier account' })
  @ApiOkEnvelope(CarrierAccountResponseDto)
  revoke(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CarrierAccountView> {
    return this.service.revoke(this.context(actor), id);
  }
}
