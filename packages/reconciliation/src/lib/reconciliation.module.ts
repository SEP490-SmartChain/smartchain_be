import { Module, type DynamicModule, type Type } from '@nestjs/common';
import { DbModule } from '@orca/db';

import { ReconciliationService } from './services/reconciliation.service';
import { ClaimsService } from './services/claims.service';

/**
 * ReconciliationModule — public API của package `@orca/reconciliation`.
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
export class ReconciliationModule {
  static withClaimsStorage(storageModule: Type<unknown>): DynamicModule {
    return {
      module: ReconciliationModule,
      imports: [DbModule, storageModule],
      providers: [ClaimsService],
      exports: [ClaimsService],
    };
  }
}
