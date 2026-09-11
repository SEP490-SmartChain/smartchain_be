import { Module } from '@nestjs/common';
import { DbModule } from '@smartchain/db';

import { PlatformTenantRepository } from './repositories/platform-tenant.repository';
import { PlatformService } from './services/platform.service';
import { TenantManagementService } from './services/tenant-management.service';

/**
 * PlatformModule — public API của package `@smartchain/platform`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule],
  controllers: [],
  providers: [
    PlatformService,
    TenantManagementService,
    PlatformTenantRepository,
  ],
  exports: [PlatformService, TenantManagementService, PlatformTenantRepository],
})
export class PlatformModule {}
