import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  AdminDivisionQueryDto,
  AdminDivisionService,
  type AdminDivisionPage,
} from '@smartchain/catalog';
import {
  CurrentUser,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@smartchain/iam';

/** Read-only province/ward catalogue for the warehouse form (no mutation over HTTP). */
@Controller('v1/admin-divisions')
@ApiTags('Admin divisions')
@ApiBearerAuth()
@RequireOrcaAction('warehouse.read')
export class AdminDivisionsController {
  constructor(private readonly divisions: AdminDivisionService) {}
  @Get('provinces')
  @ApiOperation({
    summary: 'List provinces/cities (accent-insensitive search)',
  })
  provinces(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: AdminDivisionQueryDto,
  ): Promise<AdminDivisionPage> {
    return this.divisions.provinces(
      orcaDatabaseContext(actor, 'warehouse.read'),
      query,
    );
  }
  @Get('provinces/:provinceCode/wards')
  @ApiOperation({ summary: 'List wards of one province' })
  wards(
    @CurrentUser() actor: AuthPrincipal,
    @Param('provinceCode') provinceCode: string,
    @Query() query: AdminDivisionQueryDto,
  ): Promise<AdminDivisionPage> {
    return this.divisions.wards(
      orcaDatabaseContext(actor, 'warehouse.read'),
      provinceCode,
      query,
    );
  }
}
