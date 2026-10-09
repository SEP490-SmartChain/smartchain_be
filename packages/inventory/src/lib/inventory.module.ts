import { Module } from '@nestjs/common';

import { DbModule } from '@smartchain/db';

import { InventoryClock } from './adapters/inventory-clock';
import { InventoryFacade } from './domain/inventory-facade.types';
import { UnavailableInventoryFacade } from './services/unavailable-inventory-facade';
import { InventoryReservationRepository } from './repositories/inventory-reservation.repository';
import { InventoryStockRepository } from './repositories/inventory-stock.repository';
import { PrismaInventoryReservationRepository } from './repositories/prisma-inventory-reservation.repository';
import { PrismaInventoryStockRepository } from './repositories/prisma-inventory-stock.repository';
import { InventoryReservationService } from './services/inventory-reservation.service';
import { InventoryService } from './services/inventory.service';

/**
 * InventoryModule — public API của package `@smartchain/inventory`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule],
  controllers: [],
  providers: [
    { provide: InventoryFacade, useClass: UnavailableInventoryFacade },
    InventoryService,
    InventoryReservationService,
    InventoryClock,
    {
      provide: InventoryStockRepository,
      useClass: PrismaInventoryStockRepository,
    },
    {
      provide: InventoryReservationRepository,
      useClass: PrismaInventoryReservationRepository,
    },
  ],
  exports: [InventoryService, InventoryReservationService, InventoryFacade],
})
export class InventoryModule {}
