import {
  Module,
  type DynamicModule,
  type ModuleMetadata,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@orca/db';

import { SettlementIngestService } from './services/settlement-ingest.service';

/** Worker-only: streams queued carrier settlement files into reconciliation records (UC-138). */
@Module({
  imports: [ConfigModule, DbModule],
  providers: [SettlementIngestService],
})
export class ReconciliationWorkerModule {
  /** The composition root supplies the module that provides `SettlementFileStorage`. */
  static register(options: {
    imports: NonNullable<ModuleMetadata['imports']>;
  }): DynamicModule {
    return { module: ReconciliationWorkerModule, imports: options.imports };
  }
}
