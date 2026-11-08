import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';

import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import { SlaMonitorService } from '@orca/tracking';

class SlaExceptionQueryDto {
  @ApiPropertyOptional({
    default: true,
    description: 'false also lists resolved breaches',
  })
  @IsOptional()
  @Transform(({ value }) => value !== false && value !== 'false')
  @IsBoolean()
  openOnly = true;
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;
  @ApiPropertyOptional({ description: 'nextCursor from the previous page' })
  @IsOptional()
  @IsDateString()
  before?: string;
}

/**
 * SS-1319 / UC-104: SLA breaches (overdue handover, stalled carrier progress) for platform
 * operators within their warehouse scope. Breaches resolve automatically once the condition clears.
 */
@ApiTags('shipments')
@ApiBearerAuth()
@Controller('v1/sla-exceptions')
export class SlaExceptionsController {
  constructor(private readonly monitor: SlaMonitorService) {}

  @Get()
  @RequireRoles('ORCA_ADMIN', 'OPS_DISPATCHER', 'WAREHOUSE_MANAGER')
  @RequireOrcaAction('shipment.read')
  @ApiOperation({
    summary:
      'UC-104: list SLA breaches of the warehouses the operator may access',
  })
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: SlaExceptionQueryDto,
  ) {
    return this.monitor.list(
      orcaDatabaseContext(actor, 'shipment.read'),
      query.openOnly,
      query.limit,
      query.before,
    );
  }

  @Post(':id/assign')
  @RequireRoles('ORCA_ADMIN', 'OPS_DISPATCHER')
  @RequireOrcaAction('shipment.update')
  @ApiOperation({
    summary:
      'UC-104: take ownership of a breach; repeating is idempotent, another owner is a conflict',
  })
  assign(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.monitor.assign(
      orcaDatabaseContext(actor, 'shipment.update'),
      id,
    );
  }

  @Post(':id/retry-label')
  @RequireRoles('ORCA_ADMIN', 'OPS_DISPATCHER')
  @RequireOrcaAction('shipment.update')
  @ApiOperation({
    summary:
      'Retry carrier label retrieval for an owned confirmed shipment; never creates a new waybill',
  })
  retryLabel(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.monitor.retryLabel(
      orcaDatabaseContext(actor, 'shipment.update'),
      id,
    );
  }
}
