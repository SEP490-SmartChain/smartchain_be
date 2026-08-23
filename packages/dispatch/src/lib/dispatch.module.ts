import { Module } from '@nestjs/common';

import { DispatchService } from './services/dispatch.service';

/**
 * DispatchModule — public API của package `@smartchain/dispatch`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [DispatchService],
  exports: [DispatchService],
})
export class DispatchModule {}
