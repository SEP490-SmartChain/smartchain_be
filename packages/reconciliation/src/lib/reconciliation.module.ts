import { Module } from '@nestjs/common';

import { DbModule } from '@orca/db';

import { ReconciliationService } from './services/reconciliation.service';
import { SettlementBatchService } from './services/settlement-batch.service';

/**
 * ReconciliationModule — public API của package `@orca/reconciliation`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule],
  controllers: [],
  providers: [ReconciliationService, SettlementBatchService],
  exports: [ReconciliationService, SettlementBatchService],
})
export class ReconciliationModule {}
