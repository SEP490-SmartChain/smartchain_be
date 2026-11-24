import { MockControlService } from './mock-control.service';
import { Module } from '@nestjs/common';
import {
  Mock3plController,
  MockTokenGuard,
  MockConsoleController,
} from './mock3pl.controller';
import { Mock3plService } from './mock3pl.service';
import { Mock3plStore } from './mock3pl.store';

/**
 * Giả lập 3PL với fault injection (timeout, 5xx, rate limit) để kiểm chứng
 * Retry / Circuit Breaker / Fallback trong `apps/worker`.
 */
@Module({
  imports: [],
  controllers: [Mock3plController, MockConsoleController],
  providers: [MockControlService, Mock3plService, Mock3plStore, MockTokenGuard],
})
export class Mock3plModule {}
