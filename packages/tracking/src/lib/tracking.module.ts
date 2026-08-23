import { Module } from '@nestjs/common';

import { TrackingService } from './services/tracking.service';

/**
 * TrackingModule — public API của package `@smartchain/tracking`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [TrackingService],
  exports: [TrackingService],
})
export class TrackingModule {}
