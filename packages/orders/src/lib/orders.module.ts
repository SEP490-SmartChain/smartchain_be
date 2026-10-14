import { Module } from '@nestjs/common';

import { DbModule } from '@smartchain/db';
import { CatalogModule } from '@smartchain/catalog';

import { BillingFacade } from './ports/billing-facade';
import { OrderIntakeRepository } from './repositories/order-intake.repository';
import { PrismaOrderIntakeRepository } from './repositories/prisma-order-intake.repository';

import { OrdersService } from './services/orders.service';
import { SellerOrdersService } from './services/seller-orders.service';
import { OrderImportService } from './services/order-import.service';
import { ChannelOrderEntryService } from './services/channel-order-entry.service';

/**
 * OrdersModule — public API của package `@smartchain/orders`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule, CatalogModule],
  controllers: [],
  providers: [
    OrdersService,
    SellerOrdersService,
    OrderImportService,
    ChannelOrderEntryService,
    BillingFacade,
    { provide: OrderIntakeRepository, useClass: PrismaOrderIntakeRepository },
  ],
  exports: [
    OrdersService,
    SellerOrdersService,
    OrderImportService,
    ChannelOrderEntryService,
  ],
})
export class OrdersModule {}
