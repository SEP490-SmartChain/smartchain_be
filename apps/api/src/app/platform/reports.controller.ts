import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  CurrentUser,
  RequireRoles,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  ReportQueryDto,
  LogQueryDto,
  ReportViewDto,
  ReportQueryService,
  ReportLogService,
  ReportHealthService,
  ReportOptionsDto,
  AuditLogEntryDto,
  TechnicalLogEntryDto,
} from '@orca/platform';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

@Controller('v1/reports')
@ApiTags('role-scoped-reports')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Live report authority and resource scope required')
export class ReportsController {
  constructor(
    private readonly reports: ReportQueryService,
    private readonly logs: ReportLogService,
    private readonly health: ReportHealthService,
  ) {}
  @Get('options')
  @RequireOrcaAction('report_options.read')
  @ApiOkEnvelope(ReportOptionsDto)
  @ApiOperation({
    summary: 'UC-147–154: live report views and accessible warehouse metadata',
  })
  options(@CurrentUser() actor: AuthPrincipal) {
    return this.reports.options(
      orcaDatabaseContext(actor, 'report_options.read'),
    );
  }
  @Get('seller')
  @RequireRoles('SELLER_OWNER', 'SELLER_STAFF')
  @ApiOkEnvelope(ReportViewDto)
  @ApiOperation({
    summary: 'UC-147: own seller progress and stock; Owner-only fee fields',
  })
  seller(@CurrentUser() actor: AuthPrincipal, @Query() query: ReportQueryDto) {
    return this.reports.view(
      'seller',
      orcaDatabaseContext(actor, 'report_seller.read', {
        warehouseId: query.warehouseId,
      }),
      query,
    );
  }
  @Get('warehouse')
  @RequireRoles('WAREHOUSE_MANAGER', 'OPS_DISPATCHER')
  @ApiOkEnvelope(ReportViewDto)
  @ApiOperation({
    summary:
      'UC-148: assigned warehouse throughput and evidenced handover durations',
  })
  warehouse(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: ReportQueryDto,
  ) {
    return this.reports.view(
      'warehouse',
      orcaDatabaseContext(actor, 'report_warehouse.read', {
        warehouseId: query.warehouseId,
      }),
      query,
    );
  }
  @Get('inventory')
  @RequireOrcaAction('report_inventory.read')
  @ApiOkEnvelope(ReportViewDto)
  @ApiOperation({
    summary:
      'UC-149: current stock ageing, 30-day expiry exposure and recorded decreases',
  })
  inventory(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: ReportQueryDto,
  ) {
    return this.reports.view(
      'inventory',
      orcaDatabaseContext(actor, 'report_inventory.read', {
        warehouseId: query.warehouseId,
      }),
      query,
    );
  }
  @Get('carriers')
  @RequireRoles('OPS_DISPATCHER', 'ORCA_ADMIN')
  @ApiOkEnvelope(ReportViewDto)
  @ApiOperation({
    summary:
      'UC-150: production parcel outcomes, excluding sandbox and unknown accounts',
    description:
      'When no production bookings match, sandboxPreview may contain separate sandbox-only results for the same dates and authorized warehouses.',
  })
  carriers(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: ReportQueryDto,
  ) {
    return this.reports.view(
      'carriers',
      orcaDatabaseContext(actor, 'report_carriers.read', {
        warehouseId: query.warehouseId,
      }),
      query,
    );
  }
  @Get('finance')
  @RequireRoles('ORCA_ADMIN', 'ORCA_ACCOUNTANT')
  @ApiOkEnvelope(ReportViewDto)
  @ApiOperation({
    summary:
      'UC-151: accrued fees and paired freight margin, with actual-cost coverage',
    description:
      'sellerFreight covers the full booking cohort. reconciledSellerFreight and actualCost cover the same priced, reconciled bookings; their difference is actualMargin. Missing measurements remain null.',
  })
  finance(@CurrentUser() actor: AuthPrincipal, @Query() query: ReportQueryDto) {
    return this.reports.view(
      'finance',
      orcaDatabaseContext(actor, 'report_finance.read', {
        warehouseId: query.warehouseId,
      }),
      query,
    );
  }
  @Get('audit')
  @RequireRoles('ORCA_ADMIN')
  @ApiPaginatedEnvelope(AuditLogEntryDto)
  @ApiOperation({
    summary:
      'UC-152: immutable action audit, newest insertion first; fixed safe snapshot fields',
  })
  audit(@CurrentUser() actor: AuthPrincipal, @Query() query: LogQueryDto) {
    return this.logs.audit(
      orcaDatabaseContext(actor, 'report_audit.read'),
      query,
    );
  }
  @Get('logs')
  @RequireRoles('ORCA_ADMIN', 'WAREHOUSE_MANAGER')
  @ApiPaginatedEnvelope(TechnicalLogEntryDto)
  @ApiOperation({
    summary:
      'UC-153: masked HTTP and warehouse scan attempts; best-effort telemetry, not physical proof',
  })
  technical(@CurrentUser() actor: AuthPrincipal, @Query() query: LogQueryDto) {
    return this.logs.technical(
      orcaDatabaseContext(actor, 'report_logs.read', {
        warehouseId: query.warehouseId,
      }),
      query,
    );
  }
  @Get('health')
  @RequireRoles('ORCA_ADMIN', 'OPS_DISPATCHER')
  @ApiOkEnvelope(ReportViewDto)
  @ApiOperation({
    summary:
      'UC-154: bounded queue/worker telemetry; failed jobs are distinct from dedicated DLQ',
  })
  observability(@CurrentUser() actor: AuthPrincipal) {
    return this.health.read(orcaDatabaseContext(actor, 'report_health.read'));
  }
}
