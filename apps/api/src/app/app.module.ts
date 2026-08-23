import { Module } from '@nestjs/common';

import { AllocationModule } from '@smartchain/allocation';
import { CatalogModule } from '@smartchain/catalog';
import { DbModule } from '@smartchain/db';
import { DispatchModule } from '@smartchain/dispatch';
import { FanoutModule } from '@smartchain/fanout';
import { IamModule } from '@smartchain/iam';
import { InventoryModule } from '@smartchain/inventory';
import { OrdersModule } from '@smartchain/orders';
import { PlatformModule } from '@smartchain/platform';
import { RatingModule } from '@smartchain/rating';
import { ReconciliationModule } from '@smartchain/reconciliation';
import { RulesModule } from '@smartchain/rules';
import { TrackingModule } from '@smartchain/tracking';

import { HealthController } from './health.controller';

/**
 * apps/api — composition root đồng bộ.
 *
 * Chỉ *lắp ghép* feature library, không chứa nghiệp vụ. Xác thực JWT, RBAC,
 * validate DTO, set RLS tenant context, ghi command + outbox rồi đẩy job BullMQ.
 * KHÔNG gọi API 3PL trong đường đi của request — việc đó thuộc `apps/worker`.
 */
@Module({
  imports: [
    DbModule,
    IamModule,
    CatalogModule,
    InventoryModule,
    RulesModule,
    RatingModule,
    OrdersModule,
    AllocationModule,
    DispatchModule,
    TrackingModule,
    FanoutModule,
    ReconciliationModule,
    PlatformModule,
  ],
  controllers: [HealthController],
  providers: [],
})
export class AppModule {}
