import { Module } from '@nestjs/common';

import { OrdersService } from './services/orders.service';

/**
 * OrdersModule — public API của package `@smartchain/orders`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
