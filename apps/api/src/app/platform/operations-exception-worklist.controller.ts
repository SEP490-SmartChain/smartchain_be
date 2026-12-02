import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  WarehouseQueryScope,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  ExceptionWorklistDto,
  ExceptionWorklistQueryDto,
  OperationsExceptionWorklistService,
} from '@orca/platform';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@Controller('v1/operations/exception-worklist')
@ApiTags('operations-exceptions')
@ApiBearerAuth()
@ApiErrorEnvelope(400, 'Invalid worklist query or cursor')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Live role and resource scope required')
export class OperationsExceptionWorklistController {
  constructor(private readonly worklist: OperationsExceptionWorklistService) {}

  @Get()
  @RequireRoles('ORCA_ADMIN', 'OPS_DISPATCHER', 'WAREHOUSE_MANAGER')
  @RequireOrcaAction('exception.read')
  @WarehouseQueryScope()
  @ApiOkEnvelope(ExceptionWorklistDto)
  @ApiOperation({
    summary:
      'ORCA-EXC-WORK-001: unified read-only exception worklist combining operational exceptions and SLA/dispatch alerts',
  })
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: ExceptionWorklistQueryDto,
  ): Promise<ExceptionWorklistDto> {
    return this.worklist.list(
      orcaDatabaseContext(actor, 'exception.read', {
        warehouseId: query.warehouseId,
      }),
      query,
    );
  }
}
