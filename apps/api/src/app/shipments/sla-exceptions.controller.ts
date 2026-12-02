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
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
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
import { SlaMonitorService, type SlaReason } from '@orca/tracking';

const SLA_REASON_CODES: readonly SlaReason[] = [
  'SLA.HANDOVER_OVERDUE',
  'SLA.TRACKING_STALLED',
  'DISPATCH.LABEL_RETRIES_EXHAUSTED',
];
const SLA_CURSOR_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})(?:\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i;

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
  @ApiPropertyOptional({
    description:
      'nextCursor from the previous page (<ISO-8601>|<uuid> or legacy <ISO-8601>)',
  })
  @IsOptional()
  @Matches(SLA_CURSOR_PATTERN, {
    message: 'before must be an ISO-8601 timestamp or <ISO-8601>|<uuid> cursor',
  })
  before?: string;
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Optional warehouse filter applied before SQL pagination',
  })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;
  @ApiPropertyOptional({
    enum: SLA_REASON_CODES,
    description: 'Optional reason code filter applied before SQL pagination',
  })
  @IsOptional()
  @IsIn(SLA_REASON_CODES)
  reasonCode?: SlaReason;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Optional seller filter applied before SQL pagination',
  })
  @IsOptional()
  @IsUUID()
  sellerId?: string;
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
      query.warehouseId,
      query.reasonCode,
      query.sellerId,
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
