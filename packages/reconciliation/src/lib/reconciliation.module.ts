import {
  Module,
  type DynamicModule,
  type ModuleMetadata,
  type Type,
} from '@nestjs/common';

import { DbModule } from '@orca/db';

import { ReconciliationService } from './services/reconciliation.service';
import { ClaimsService } from './services/claims.service';
import { ClaimEvidenceTaskService } from './services/claim-evidence-task.service';
import { SettlementBatchService } from './services/settlement-batch.service';
import { SettlementReviewService } from './services/settlement-review.service';

/**
 * ReconciliationModule — public API của package `@orca/reconciliation`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule],
  controllers: [],
  providers: [
    ReconciliationService,
    SettlementBatchService,
    SettlementReviewService,
  ],
  exports: [
    ReconciliationService,
    SettlementBatchService,
    SettlementReviewService,
  ],
})
export class ReconciliationModule {
  static withClaimsStorage(storageModule: Type<unknown>): DynamicModule {
    return {
      module: ReconciliationModule,
      imports: [DbModule, storageModule],
      providers: [ClaimsService, ClaimEvidenceTaskService],
      exports: [ClaimsService, ClaimEvidenceTaskService],
    };
  }
  /** The composition root supplies the module that provides `SettlementFileStorage`. */
  static register(options: {
    imports: NonNullable<ModuleMetadata['imports']>;
  }): DynamicModule {
    return { module: ReconciliationModule, imports: options.imports };
  }
}
