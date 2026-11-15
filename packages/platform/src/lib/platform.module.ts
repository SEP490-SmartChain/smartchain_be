import {
  Module,
  type DynamicModule,
  type ModuleMetadata,
} from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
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
import { RateProposalService } from './services/rate-proposal.service';
import {
  RateCollectionQueueService,
  RATE_COLLECTION_QUEUE,
} from './services/rate-collection-queue';

/**
 * PlatformModule — dashboard, analytics, audit log, integration error log.
 * Warehouse đã được chuyển sang packages/catalog theo Package Diagram (Report 4, p.11).
 */
@Module({
  imports: [
    DbModule,
    AiGatewayModule,
    ConfigModule,
    BullModule.registerQueue({ name: RATE_COLLECTION_QUEUE }),
  ],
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
    RateCollectionQueueService,
    RateProposalService,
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
    RateCollectionQueueService,
    RateProposalService,
  ],
})
export class PlatformModule {
  /** The imports must provide PurchaseCostPort (RatingModule) so proposals price routes from purchase cards. */
  static register(options: {
    imports: NonNullable<ModuleMetadata['imports']>;
  }): DynamicModule {
    return { module: PlatformModule, imports: options.imports };
  }
}
