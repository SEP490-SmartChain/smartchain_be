import { Module } from '@nestjs/common';

import { FanoutService } from './services/fanout.service';

/**
 * FanoutModule — public API của package `@smartchain/fanout`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [FanoutService],
  exports: [FanoutService],
})
export class FanoutModule {}
