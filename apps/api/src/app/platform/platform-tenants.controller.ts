import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { RequireRoles } from '@smartchain/iam';
import {
  TenantDetailResponseDto,
  TenantListQueryDto,
  TenantManagementService,
  TenantSummaryResponseDto,
  UpdateTenantStatusDto,
} from '@smartchain/platform';
import type { CursorPaginatedData } from '@smartchain/shared';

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
  @ApiErrorEnvelope(404, 'Tenant not found')
  async getTenantDetail(
    @Param('idOrSlug') idOrSlug: string,
  ): Promise<TenantDetailResponseDto> {
    return this.tenantService.getTenantByIdOrSlug(idOrSlug);
  }

  @Patch(':id/status')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Update workspace status (ACTIVE or SUSPENDED)',
  })
  @ApiOkEnvelope(TenantSummaryResponseDto, {
    description: 'Updated tenant information',
  })
  @ApiErrorEnvelope(404, 'Tenant not found')
  async updateTenantStatus(
    @Param('id') id: string,
    @Body() dto: UpdateTenantStatusDto,
  ): Promise<TenantSummaryResponseDto> {
    return this.tenantService.updateTenantStatus(id, dto.status);
  }
}
