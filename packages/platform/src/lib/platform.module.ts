import { Module } from '@nestjs/common';
import { DbModule } from '@smartchain/db';

import { PlatformDashboardService } from './services/platform-dashboard.service';
import { PlatformService } from './services/platform.service';

/**
 * PlatformModule — dashboard, analytics, audit log, integration error log.
 * Warehouse đã được chuyển sang packages/catalog theo Package Diagram (Report 4, p.11).
 */
@Module({
  imports: [DbModule],
  controllers: [],
  providers: [PlatformService, PlatformDashboardService],
  exports: [PlatformService, PlatformDashboardService],
})
export class PlatformModule {}
