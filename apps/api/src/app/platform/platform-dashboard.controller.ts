import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireRoles } from '@smartchain/iam';
import {
  PlatformDashboardService,
  SystemDashboardOverviewResponseDto,
} from '@smartchain/platform';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('Platform - Dashboard')
@ApiBearerAuth()
@RequireRoles('SUPER_ADMIN')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Requires SUPER_ADMIN role')
@Controller('v1/platform/dashboard')
export class PlatformDashboardController {
  constructor(private readonly dashboardService: PlatformDashboardService) {}

  @Get('overview')
  @ApiOperation({
    summary: 'Get 360-degree system dashboard overview for Super Admin Console',
  })
  @ApiOkEnvelope(SystemDashboardOverviewResponseDto, {
    description:
      'Platform overview metrics including tenants, users, carriers, and system health',
  })
  async getOverview(): Promise<SystemDashboardOverviewResponseDto> {
    return this.dashboardService.getSystemOverview();
  }

  @Get()
  @ApiOperation({
    summary: 'Alias for system dashboard overview',
  })
  @ApiOkEnvelope(SystemDashboardOverviewResponseDto, {
    description: 'Platform overview metrics',
  })
  async getDashboard(): Promise<SystemDashboardOverviewResponseDto> {
    return this.dashboardService.getSystemOverview();
  }
}
