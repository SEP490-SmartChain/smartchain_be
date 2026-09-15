import { Module } from '@nestjs/common';
import { DbModule } from '@smartchain/db';

import { CarrierManagementRepository } from './repositories/carrier-management.repository';
import { CarrierManagementService } from './services/carrier-management.service';
import { CatalogService } from './services/catalog.service';

/**
 * CatalogModule — public API của package `@smartchain/catalog`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule],
  controllers: [],
  providers: [
    CatalogService,
    CarrierManagementRepository,
    CarrierManagementService,
  ],
  exports: [CatalogService, CarrierManagementService],
})
export class CatalogModule {}
