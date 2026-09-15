import { Module } from '@nestjs/common';
import { DbModule } from '@smartchain/db';

import { PlatformDashboardService } from './services/platform-dashboard.service';
import { PlatformService } from './services/platform.service';

/**
 * PlatformModule — public API của package `@smartchain/platform`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule],
  controllers: [],
  providers: [PlatformService, PlatformDashboardService],
  exports: [PlatformService, PlatformDashboardService],
})
export class PlatformModule {}
