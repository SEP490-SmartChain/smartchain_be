import { Module } from '@nestjs/common';

import { ReconciliationService } from './services/reconciliation.service';

/**
 * ReconciliationModule — public API của package `@smartchain/reconciliation`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [ReconciliationService],
  exports: [ReconciliationService],
})
export class ReconciliationModule {}
