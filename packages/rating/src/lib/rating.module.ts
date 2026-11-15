import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CatalogModule } from '@orca/catalog';
import { DbModule } from '@orca/db';
import { TariffRepository } from './repositories/tariff.repository';
import { RatingCache } from './adapters/rating-cache';

import { RatingService } from './services/rating.service';
import {
  AllocationCostPort,
  CarrierSimulationPort,
  PurchaseCostPort,
} from '@orca/shared';
import { AllocationCostService } from './services/allocation-cost.service';
import { CarrierSimulationService } from './services/carrier-simulation.service';
import { PurchaseCostService } from './services/purchase-cost.service';

/**
 * RatingModule — public API của package `@orca/rating`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule, ConfigModule, CatalogModule],
  controllers: [],
  providers: [
    RatingService,
    TariffRepository,
    RatingCache,
    { provide: AllocationCostPort, useClass: AllocationCostService },
    { provide: CarrierSimulationPort, useClass: CarrierSimulationService },
    { provide: PurchaseCostPort, useClass: PurchaseCostService },
  ],
  exports: [
    RatingService,
    TariffRepository,
    AllocationCostPort,
    CarrierSimulationPort,
    PurchaseCostPort,
  ],
})
export class RatingModule {}
