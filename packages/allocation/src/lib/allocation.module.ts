import {
  Module,
  type DynamicModule,
  type ModuleMetadata,
  type Type,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@orca/db';
import { InventoryModule } from '@orca/inventory';
import { AllocationSimulationPort } from '@orca/shared';
import { AllocationSimulationService } from './services/allocation-simulation.service';

import { AllocationService } from './services/allocation.service';
import { PickingService } from './services/picking.service';
import { PackingService } from './services/packing.service';
import { PickWaveRequestService } from './services/pick-wave-request.service';

/**
 * AllocationModule — public API của package `@orca/allocation`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule, ConfigModule, InventoryModule],
  controllers: [],
  providers: [
    PickingService,
    PickWaveRequestService,
    PackingService,
    {
      provide: AllocationSimulationPort,
      useClass: AllocationSimulationService,
    },
  ],
  exports: [
    PickingService,
    PickWaveRequestService,
    PackingService,
    AllocationSimulationPort,
  ],
})
export class AllocationModule {
  static withEvidenceStorage(storageModule: Type<unknown>): DynamicModule {
    return { module: AllocationModule, imports: [storageModule] };
  }
  static register(
    imports: NonNullable<ModuleMetadata['imports']>,
  ): DynamicModule {
    return {
      module: AllocationModule,
      imports,
      providers: [AllocationService],
      exports: [AllocationService],
    };
  }
}
