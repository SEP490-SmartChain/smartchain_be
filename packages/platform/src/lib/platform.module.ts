import { Module } from '@nestjs/common';
import { DbModule } from '@smartchain/db';

import { PrismaWarehouseRepository } from './repositories/prisma-warehouse.repository';
import { WarehouseRepository } from './repositories/warehouse.repository';
import { WarehouseService } from './services/warehouse.service';

@Module({
  imports: [DbModule],
  providers: [
    WarehouseService,
    { provide: WarehouseRepository, useClass: PrismaWarehouseRepository },
  ],
  exports: [WarehouseService],
})
export class PlatformModule {}
