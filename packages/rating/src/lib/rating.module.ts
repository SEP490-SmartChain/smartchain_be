import { Module } from '@nestjs/common';

import { RatingService } from './services/rating.service';

/**
 * RatingModule — public API của package `@smartchain/rating`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [RatingService],
  exports: [RatingService],
})
export class RatingModule {}
