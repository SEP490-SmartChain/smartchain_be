import { Module } from '@nestjs/common';

import { CatalogService } from './services/catalog.service';

/**
 * CatalogModule — public API của package `@smartchain/catalog`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [CatalogService],
  exports: [CatalogService],
})
export class CatalogModule {}
