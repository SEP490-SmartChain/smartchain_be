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

import { CurrentUser, RequireRoles, type AuthPrincipal } from '@smartchain/iam';
import {
  TenantDetailResponseDto,
  TenantListQueryDto,
  TenantManagementService,
  TenantIdOrSlugParamDto,
  TenantSummaryResponseDto,
  UpdateTenantStatusDto,
} from '@smartchain/platform';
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
@RequireRoles('SUPER_ADMIN')
@ApiErrorEnvelope(400, 'Validation failed')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Requires SUPER_ADMIN role')
@Controller('v1/platform/tenants')
export class PlatformTenantsController {
  constructor(private readonly tenantService: TenantManagementService) {}

  @Get()
  @ApiOperation({
    summary:
      'List all tenants with cursor pagination, search, and status filter',
  })
  @ApiPaginatedEnvelope(TenantSummaryResponseDto, 'Paginated list of tenants')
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
  @ApiOperation({
    summary: 'Update workspace status (ACTIVE or SUSPENDED)',
  })
  @ApiOkEnvelope(TenantSummaryResponseDto, {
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
  ): Promise<TenantSummaryResponseDto> {
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const requestId = getRequestId(req);

    return this.tenantService.updateTenantStatus(id, dto.status, {
      actorId: user.userId,
      actorEmail: user.email,
      requestId,
      ip,
    });
  }
}
