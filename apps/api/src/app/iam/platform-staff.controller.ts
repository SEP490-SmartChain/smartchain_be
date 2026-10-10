import type { CursorPaginatedData } from '@smartchain/shared';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AssignStaffWarehousesDto,
  CurrentUser,
  PlatformStaffQueryDto,
  PlatformStaffResponseDto,
  PlatformStaffService,
  RequireAction,
  RequireRoles,
  StaffWarehouseOptionDto,
  type AuthPrincipal,
} from '@smartchain/iam';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('Platform staff')
@ApiBearerAuth()
@RequireRoles('ORCA_ADMIN')
@ApiErrorEnvelope(
  400,
  'VALIDATION.INVALID_REQUEST or IAM.INVALID_WAREHOUSE_ASSIGNMENT',
)
@ApiErrorEnvelope(401, 'AUTH.UNAUTHENTICATED')
@ApiErrorEnvelope(403, 'AUTH.FORBIDDEN — ORCA_ADMIN required')
@Controller('v1/admin/staff')
export class PlatformStaffController {
  constructor(private readonly staff: PlatformStaffService) {}

  @Get()
  @RequireAction('staff.read')
  @ApiOperation({
    summary: 'List active platform staff and current warehouse assignments',
  })
  @ApiPaginatedEnvelope(PlatformStaffResponseDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: PlatformStaffQueryDto,
  ): Promise<CursorPaginatedData<PlatformStaffResponseDto>> {
    return this.staff.list(actor, query);
  }
  @Get('warehouse-options')
  @ApiOperation({
    summary: 'List active platform warehouses available for assignment',
  })
  @ApiPaginatedEnvelope(StaffWarehouseOptionDto)
  warehouseOptions(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: PlatformStaffQueryDto,
  ): Promise<CursorPaginatedData<StaffWarehouseOptionDto>> {
    return this.staff.warehouseOptions(actor, query);
  }
  @Put(':id/warehouses')
  @RequireAction('warehouse.assign')
  @ApiOperation({
    summary:
      'Replace warehouse assignments; [] revokes all. Repeated identical requests have no additional effect.',
  })
  @ApiOkEnvelope(PlatformStaffResponseDto)
  @ApiErrorEnvelope(
    404,
    'IAM.PLATFORM_STAFF_NOT_FOUND — active platform account required',
  )
  replace(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: AssignStaffWarehousesDto,
  ): Promise<PlatformStaffResponseDto> {
    return this.staff.replace(actor, id, input);
  }
}
