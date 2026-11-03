import { Module } from '@nestjs/common';
import { DbModule } from '@orca/db';
import { ConfigModule } from '@nestjs/config';
import { ReportClock } from './domain/report-range';
import { ReportQueryService } from './services/report-query.service';
import { ReportLogService } from './services/report-log.service';
import { ReportHealthService } from './services/report-health.service';
import { WebhookReportService } from './services/webhook-report.service';

import { PlatformDashboardService } from './services/platform-dashboard.service';
import { PlatformService } from './services/platform.service';
import { AiGatewayModule } from './ai/ai-gateway.module';
import { RateIntelligenceService } from './services/rate-intelligence.service';

/**
 * PlatformModule — dashboard, analytics, audit log, integration error log.
 * Warehouse đã được chuyển sang packages/catalog theo Package Diagram (Report 4, p.11).
 */
@Module({
  imports: [DbModule, AiGatewayModule, ConfigModule],
  controllers: [],
  providers: [
    PlatformService,
    PlatformDashboardService,
    ReportClock,
    ReportQueryService,
    ReportLogService,
    ReportHealthService,
    WebhookReportService,
    RateIntelligenceService,
  ],
  exports: [
    PlatformService,
    PlatformDashboardService,
    AiGatewayModule,
    ReportQueryService,
    ReportLogService,
    ReportHealthService,
    WebhookReportService,
    RateIntelligenceService,
  ],
})
export class PlatformModule {}
