import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  WebhookReportQueryDto,
  WebhookReportService,
  WebhookDeliverySummaryDto,
  WebhookDeliveryEntryDto,
} from '@orca/platform';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

@Controller('v1/reports/webhooks')
@ApiTags('webhook-delivery-reports')
@ApiBearerAuth()
@ApiErrorEnvelope(
  403,
  'Live Admin or scoped Ops health-report authority required',
)
export class WebhookReportsController {
  constructor(private readonly reports: WebhookReportService) {}
  @Get('summary')
  @RequireOrcaAction('report_health.read')
  @ApiOperation({
    summary:
      'SS-1259: counts by delivery state, filtered by period and visible warehouse scope',
  })
  @ApiOkEnvelope(WebhookDeliverySummaryDto)
  summary(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: WebhookReportQueryDto,
  ) {
    return this.reports.summary(
      orcaDatabaseContext(actor, 'report_health.read'),
      query,
    );
  }
  @Get()
  @RequireOrcaAction('report_health.read')
  @ApiOperation({
    summary:
      'SS-1259: paginated delivery metadata, stable ID order, no endpoint URL or payload',
  })
  @ApiPaginatedEnvelope(WebhookDeliveryEntryDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: WebhookReportQueryDto,
  ) {
    return this.reports.list(
      orcaDatabaseContext(actor, 'report_health.read'),
      query,
    );
  }
}
