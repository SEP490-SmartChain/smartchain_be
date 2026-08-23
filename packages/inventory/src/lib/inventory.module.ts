import { Module } from '@nestjs/common';

import { InventoryService } from './services/inventory.service';

/**
 * InventoryModule — public API của package `@smartchain/inventory`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [InventoryService],
  exports: [InventoryService],
})
export class InventoryModule {}
