import { Module } from '@nestjs/common';

import { DbModule } from '@smartchain/db';

import { InventoryStockRepository } from './repositories/inventory-stock.repository';
import { PrismaInventoryStockRepository } from './repositories/prisma-inventory-stock.repository';
import { InventoryService } from './services/inventory.service';

/**
 * InventoryModule — public API của package `@smartchain/inventory`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule],
  controllers: [],
  providers: [
    InventoryService,
    {
      provide: InventoryStockRepository,
      useClass: PrismaInventoryStockRepository,
    },
  ],
  exports: [InventoryService],
})
export class InventoryModule {}
