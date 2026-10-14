import { Module } from '@nestjs/common';

import { DbModule } from '@smartchain/db';

import { PrismaWarehouseLayoutRepository } from './repositories/prisma-warehouse-layout.repository';
import { PrismaWarehouseRepository } from './repositories/prisma-warehouse.repository';
import { WarehouseLayoutRepository } from './repositories/warehouse-layout.repository';
import { WarehouseRepository } from './repositories/warehouse.repository';
import { WarehouseLayoutService } from './services/warehouse-layout.service';
import { WarehouseService } from './services/warehouse.service';
import { AdminDivisionService } from './services/admin-division.service';

/** SS-1059: platform warehouse ownership has a dedicated Nest module. */
@Module({
  imports: [DbModule],
  providers: [
    WarehouseService,
    WarehouseLayoutService,
    AdminDivisionService,
    { provide: WarehouseRepository, useClass: PrismaWarehouseRepository },
    {
      provide: WarehouseLayoutRepository,
      useClass: PrismaWarehouseLayoutRepository,
    },
  ],
  exports: [WarehouseService, WarehouseLayoutService, AdminDivisionService],
})
export class WarehouseModule {}
