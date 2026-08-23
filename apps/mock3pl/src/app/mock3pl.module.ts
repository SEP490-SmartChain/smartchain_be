import { Module } from '@nestjs/common';

/**
 * Giả lập 3PL với fault injection (timeout, 5xx, rate limit) để kiểm chứng
 * Retry / Circuit Breaker / Fallback trong `apps/worker`.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [],
})
export class Mock3plModule {}
