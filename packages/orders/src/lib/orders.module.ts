import { Module } from '@nestjs/common';

import { DbModule } from '@smartchain/db';

import { BillingFacade } from './ports/billing-facade';
import { OrderIntakeRepository } from './repositories/order-intake.repository';
import { PrismaOrderIntakeRepository } from './repositories/prisma-order-intake.repository';

import { OrdersService } from './services/orders.service';

/**
 * OrdersModule — public API của package `@smartchain/orders`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule],
  controllers: [],
  providers: [
    OrdersService,
    BillingFacade,
    { provide: OrderIntakeRepository, useClass: PrismaOrderIntakeRepository },
  ],
  exports: [OrdersService],
})
export class OrdersModule {}
