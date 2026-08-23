import { Module } from '@nestjs/common';

import { AllocationService } from './services/allocation.service';

/**
 * AllocationModule — public API của package `@smartchain/allocation`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [AllocationService],
  exports: [AllocationService],
})
export class AllocationModule {}
