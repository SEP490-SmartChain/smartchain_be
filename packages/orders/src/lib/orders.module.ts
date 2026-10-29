import { OrderLifecycleService } from './services/order-lifecycle.service';
import { OrderPolicyService } from './services/order-policy.service';
import { OrderNotificationSource } from './services/order-notification-source';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@orca/db';
import { CatalogModule } from '@orca/catalog';

import { BillingFacade } from './ports/billing-facade';
import { SellerWithdrawalService } from './services/seller-withdrawal.service';
import { OrderIntakeRepository } from './repositories/order-intake.repository';
import { PrismaOrderIntakeRepository } from './repositories/prisma-order-intake.repository';

import { OrdersService } from './services/orders.service';
import { SellerOrdersService } from './services/seller-orders.service';
import { OrderImportService } from './services/order-import.service';
import { ChannelOrderEntryService } from './services/channel-order-entry.service';
import { SellerSheetConnectionService } from './services/seller-sheet-connection.service';
import { ManagedSheetSetupService } from './services/managed-sheet-setup.service';
import { ManagedSheetProvisioner } from './ports/managed-sheet-provisioner';
import { N8nManagedSheetProvisioner } from './adapters/n8n-managed-sheet-provisioner';

/**
 * OrdersModule — public API của package `@orca/orders`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule, CatalogModule, ConfigModule],
  controllers: [],
  providers: [
    OrderLifecycleService,
    OrderPolicyService,
    OrderNotificationSource,
    OrdersService,
    SellerWithdrawalService,
    SellerOrdersService,
    OrderImportService,
    ChannelOrderEntryService,
    SellerSheetConnectionService,
    ManagedSheetSetupService,
    { provide: ManagedSheetProvisioner, useClass: N8nManagedSheetProvisioner },
    BillingFacade,
    { provide: OrderIntakeRepository, useClass: PrismaOrderIntakeRepository },
  ],
  exports: [
    OrderLifecycleService,
    OrderPolicyService,
    OrderNotificationSource,
    SellerWithdrawalService,
    OrdersService,
    SellerOrdersService,
    OrderImportService,
    ChannelOrderEntryService,
    SellerSheetConnectionService,
    ManagedSheetSetupService,
  ],
})
export class OrdersModule {}
