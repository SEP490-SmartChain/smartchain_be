import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import {
  CurrentUser,
  RequireAction,
  RequireRoles,
  TenantDetailResponseDto,
  TenantIdOrSlugParamDto,
  TenantListQueryDto,
  TenantManagementService,
  TenantSummaryResponseDto,
  UpdateTenantStatusDto,
  type AuthPrincipal,
} from '@smartchain/iam';
import type { CursorPaginatedData } from '@smartchain/shared';

import {
  getRequestId,
  type HttpRequestContext,
} from '../common/http/request-context';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('Platform - Tenants')
@ApiBearerAuth()
@RequireRoles('ORCA_ADMIN')
@ApiErrorEnvelope(400, 'Validation failed')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Requires ORCA_ADMIN role')
@Controller('v1/platform/tenants')
export class PlatformTenantsController {
  constructor(private readonly tenantService: TenantManagementService) {}

  @Get()
  @ApiOperation({
    summary:
      'List all tenants with cursor pagination, search, and status filter',
  })
  @ApiPaginatedEnvelope(TenantSummaryResponseDto, 'Paginated list of tenants')
  @ApiErrorEnvelope(
    422,
    'Invalid date range: registeredTo must be >= registeredFrom',
  )
  async listTenants(
    @Query() query: TenantListQueryDto,
  ): Promise<CursorPaginatedData<TenantSummaryResponseDto>> {
    return this.tenantService.listTenants(query);
  }

  @Get(':idOrSlug')
  @ApiOperation({
    summary: 'Get detailed workspace information by UUID or workspace slug',
  })
  @ApiOkEnvelope(TenantDetailResponseDto, {
    description: 'Detailed tenant information',
  })
  @ApiErrorEnvelope(400, 'Invalid UUID or slug format')
  @ApiErrorEnvelope(404, 'Tenant not found')
  async getTenantDetail(
    @Param() params: TenantIdOrSlugParamDto,
  ): Promise<TenantDetailResponseDto> {
    return this.tenantService.getTenantByIdOrSlug(params.idOrSlug);
  }

  @Patch(':id/status')
  @HttpCode(200)
  @RequireAction('seller.suspend', 'seller.reactivate')
  @ApiOperation({
    summary: 'Update workspace status (ACTIVE or SUSPENDED)',
  })
  @ApiOkEnvelope(TenantDetailResponseDto, {
    description: 'Updated tenant information',
  })
  @ApiErrorEnvelope(400, 'Invalid UUID parameter or validation failed')
  @ApiErrorEnvelope(404, 'Tenant not found')
  @ApiErrorEnvelope(409, 'Tenant already in requested status')
  async updateTenantStatus(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateTenantStatusDto,
    @CurrentUser() user: AuthPrincipal,
    @Req() req: Request & HttpRequestContext,
  ): Promise<TenantDetailResponseDto> {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const requestId = getRequestId(req);

    return this.tenantService.updateTenantStatus(id, dto, {
      actorId: user.userId,
      actorEmail: user.email,
      requestId,
      ip,
    });
  }
}
