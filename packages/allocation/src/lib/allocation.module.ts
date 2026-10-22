import {
  Module,
  type DynamicModule,
  type ModuleMetadata,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@orca/db';
import { InventoryModule } from '@orca/inventory';

import { AllocationService } from './services/allocation.service';

/**
 * AllocationModule — public API của package `@orca/allocation`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule, ConfigModule, InventoryModule],
  controllers: [],
  providers: [],
  exports: [],
})
export class AllocationModule {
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
