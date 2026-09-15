import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import {
  CarrierCredentialResponseDto,
  CarrierCredentialService,
  carrierCredentialTenantRequired,
  CarrierSummaryDto,
  CreateCarrierCredentialDto,
  ListCarrierCredentialsQueryDto,
  PingTestResultDto,
  UpdateCarrierCredentialDto,
} from '@smartchain/catalog';
import { CurrentUser, RequireRoles, type AuthPrincipal } from '@smartchain/iam';

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('carrier-credentials')
@Controller('v1/carrier-credentials')
@ApiBearerAuth()
@ApiErrorEnvelope(400, 'Invalid request data')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Access denied')
@ApiErrorEnvelope(404, 'Carrier credential configuration not found')
export class CarrierCredentialController {
  constructor(private readonly service: CarrierCredentialService) {}

  /**
   * Task 1-16: Add carrier API key configuration (BUC-16)
   */
  @Post()
  @HttpCode(201)
  @RequireRoles('TENANT_ADMIN')
  @ApiOperation({
    summary: 'Add carrier API key configuration',
    description:
      'Connect a 3PL carrier account (GHTK, GHN, Viettel Post...). ' +
      'Key is encrypted with AES-256-GCM at-rest. Only masked preview is returned.',
  })
  @ApiCreatedEnvelope(
    CarrierCredentialResponseDto,
    'Carrier credential configuration created successfully',
  )
  @ApiErrorEnvelope(
    409,
    'Carrier is already configured for the selected environment',
  )
  async create(
    @CurrentUser() user: AuthPrincipal,
    @Body() dto: CreateCarrierCredentialDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CarrierCredentialResponseDto> {
    response.setHeader('Cache-Control', 'no-store');
    const tenantId = this.requireTenantId(user);
    return this.service.create(tenantId, dto);
  }

  /**
   * List carrier credential configurations for current Tenant
   */
  @Get()
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN', 'DISPATCHER', 'ACCOUNTANT')
  @ApiOperation({
    summary: 'List carrier credential configurations for current Tenant',
    description:
      'List connected carrier configurations for current tenant. ' +
      'Plaintext key is never returned in response payload.',
  })
  @ApiOkEnvelope(CarrierCredentialResponseDto, {
    isArray: true,
    description: 'List of carrier credential configurations',
  })
  async findAll(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: ListCarrierCredentialsQueryDto,
  ): Promise<readonly CarrierCredentialResponseDto[]> {
    const tenantId = this.requireTenantId(user);
    return this.service.findAll(tenantId, query);
  }

  /**
   * List supported carrier providers catalog
   */
  @Get('carriers')
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN', 'DISPATCHER', 'ACCOUNTANT')
  @ApiOperation({
    summary: 'List supported carrier providers catalog',
    description:
      'Retrieve supported 3PL carriers catalog (GHTK, GHN, Viettel Post...) for selection dropdown.',
  })
  @ApiOkEnvelope(CarrierSummaryDto, {
    isArray: true,
    description: 'List of supported carrier providers',
  })
  async getActiveCarriers(): Promise<readonly CarrierSummaryDto[]> {
    return this.service.getActiveCarriers();
  }

  /**
   * Get single carrier credential details by ID
   */
  @Get(':id')
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN', 'DISPATCHER', 'ACCOUNTANT')
  @ApiOperation({
    summary: 'Get carrier credential configuration details',
    description: 'Get credential details by ID (returns masked preview only).',
  })
  @ApiOkEnvelope(CarrierCredentialResponseDto, {
    description: 'Carrier credential configuration details',
  })
  async findOne(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<CarrierCredentialResponseDto> {
    const tenantId = this.requireTenantId(user);
    return this.service.findById(tenantId, id);
  }

  /**
   * Update carrier API key configuration
   */
  @Patch(':id')
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN')
  @ApiOperation({
    summary: 'Update carrier API key configuration',
    description:
      'Update configuration name, environment, or API key. ' +
      'If a new API key is provided, connection status automatically resets to UNVERIFIED.',
  })
  @ApiOkEnvelope(CarrierCredentialResponseDto, {
    description: 'Updated carrier credential configuration',
  })
  async update(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() dto: UpdateCarrierCredentialDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CarrierCredentialResponseDto> {
    response.setHeader('Cache-Control', 'no-store');
    const tenantId = this.requireTenantId(user);
    return this.service.update(tenantId, id, dto);
  }

  /**
   * Remove carrier API key configuration (Soft Delete)
   */
  @Delete(':id')
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN')
  @ApiOperation({
    summary: 'Remove carrier API key configuration',
    description:
      'Disconnect carrier account. Uses soft delete to preserve historical order and reconciliation data.',
  })
  async delete(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<{ message: string }> {
    const tenantId = this.requireTenantId(user);
    await this.service.delete(tenantId, id);
    return { message: 'Carrier credential connection removed successfully.' };
  }

  /**
   * Test carrier API connection (Ping Test)
   */
  @Post(':id/test')
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN')
  @ApiOperation({
    summary: 'Test carrier API connection (Ping Test)',
    description:
      'Send live HTTP request to carrier Sandbox/Staging API (8s timeout), ' +
      'measure response latency and update status to CONNECTED / FAILED in database.',
  })
  @ApiOkEnvelope(PingTestResultDto, {
    description: 'Carrier API connection ping test result',
  })
  async pingTest(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<PingTestResultDto> {
    const tenantId = this.requireTenantId(user);
    return this.service.pingTest(tenantId, id);
  }

  private requireTenantId(user: AuthPrincipal): string {
    if (!user.tenantId) {
      throw carrierCredentialTenantRequired();
    }
    return user.tenantId;
  }
}
