import { Module } from '@nestjs/common';
import { DbModule } from '@orca/db';

import { PlatformDashboardService } from './services/platform-dashboard.service';
import { PlatformService } from './services/platform.service';
import { AiGatewayModule } from './ai/ai-gateway.module';

/**
 * PlatformModule — dashboard, analytics, audit log, integration error log.
 * Warehouse đã được chuyển sang packages/catalog theo Package Diagram (Report 4, p.11).
 */
@Module({
  imports: [DbModule, AiGatewayModule],
  controllers: [],
  providers: [PlatformService, PlatformDashboardService],
  exports: [PlatformService, PlatformDashboardService, AiGatewayModule],
})
export class PlatformModule {}
