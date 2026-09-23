import { Body, Controller, Get, HttpCode, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  CurrentUser,
  RequireRoles,
  UpdateWorkspaceSettingsDto,
  WorkspaceSettingsResponseDto,
  WorkspaceSettingsService,
  type AuthPrincipal,
} from '@smartchain/iam';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('workspace-settings')
@ApiBearerAuth()
@RequireRoles('TENANT_ADMIN')
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'Tenant Admin access is required')
@Controller('v1/iam/workspace')
export class WorkspaceSettingsController {
  constructor(private readonly workspace: WorkspaceSettingsService) {}

  @Get()
  @ApiOperation({ summary: 'Get the current workspace name and logo' })
  @ApiOkEnvelope(WorkspaceSettingsResponseDto)
  get(@CurrentUser() actor: AuthPrincipal) {
    return this.workspace.get(actor);
  }

  @Patch()
  @HttpCode(200)
  @ApiOperation({ summary: 'Update the current workspace name and logo' })
  @ApiOkEnvelope(WorkspaceSettingsResponseDto)
  @ApiErrorEnvelope(400, 'Invalid workspace name or logo reference')
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: UpdateWorkspaceSettingsDto,
  ) {
    return this.workspace.update(actor, input);
  }
}
