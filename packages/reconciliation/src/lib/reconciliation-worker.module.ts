import {
  Module,
  type DynamicModule,
  type ModuleMetadata,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';

import { DbModule } from '@orca/db';

import { SettlementIngestService } from './services/settlement-ingest.service';
import {
  RECON_DEADLINE_QUEUE,
  SettlementDeadlineProcessor,
  SettlementDeadlineSchedule,
} from './services/settlement-deadline.service';

/** Worker-only: streams queued carrier settlement files into reconciliation records (UC-138). */
@Module({
  imports: [
    ConfigModule,
    DbModule,
    BullModule.registerQueue({ name: RECON_DEADLINE_QUEUE }),
  ],
  providers: [
    SettlementIngestService,
    SettlementDeadlineSchedule,
    SettlementDeadlineProcessor,
  ],
})
export class ReconciliationWorkerModule {
  /** The composition root supplies the module that provides `SettlementFileStorage`. */
  static register(options: {
    imports: NonNullable<ModuleMetadata['imports']>;
  }): DynamicModule {
    return { module: ReconciliationWorkerModule, imports: options.imports };
  }
}
