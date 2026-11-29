import {
  Module,
  type DynamicModule,
  type ModuleMetadata,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@orca/db';
import { CatalogModule } from '@orca/catalog';
import { InventoryModule } from '@orca/inventory';
import { RulesModule } from '@orca/rules';
import { DispatchRepository } from './repositories/dispatch.repository';
import { RedisCarrierBreaker } from './adapters/redis-carrier-breaker';

import { DispatchService } from './services/dispatch.service';
import { CarrierPricingService } from './services/carrier-pricing.service';
import { OrderCancellationService } from './services/order-cancellation.service';
import { RealCarrierBookingClient } from './adapters/real-carrier-booking.client';
import { AxiosCarrierBookingHttpClient } from './adapters/axios-carrier-booking.client';
import {
  Mock3plCarrierBookingClient,
  RoutingCarrierBookingClient,
} from './adapters/mock3pl-carrier-booking.client';
import {
  CarrierBookingClient,
  CarrierBookingHttpClient,
} from './ports/carrier-booking.client';
import {
  OrderFreightPort,
  OrderParcelQuotePort,
  OriginScopePort,
  SellerQuotePort,
} from './seller-freight/shared/ports';
import { SELLER_FREIGHT_PRICING_PROVIDERS } from './seller-freight/pricing';
import { SELLER_FREIGHT_ORDER_PROVIDERS } from './seller-freight/order-lookup';
import { SELLER_FREIGHT_RUNTIME_PROVIDERS } from './seller-freight/runtime';
import { DispatchReviewService } from './seller-freight/dispatch-review/dispatch-review.service';
import { DispatchReviewPort } from './seller-freight/shared/dispatch-review';

/**
 * DispatchModule — public API của package `@orca/dispatch`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [
    ConfigModule,
    DbModule,
    CatalogModule,
    RulesModule,
    InventoryModule,
  ],
  controllers: [],
  providers: [
    OrderCancellationService,
    DispatchService,
    CarrierPricingService,
    DispatchRepository,
    RedisCarrierBreaker,
    RealCarrierBookingClient,
    Mock3plCarrierBookingClient,
    RoutingCarrierBookingClient,
    { provide: CarrierBookingClient, useExisting: RoutingCarrierBookingClient },
    {
      provide: CarrierBookingHttpClient,
      useClass: AxiosCarrierBookingHttpClient,
    },
    ...SELLER_FREIGHT_RUNTIME_PROVIDERS,
    ...SELLER_FREIGHT_PRICING_PROVIDERS,
    ...SELLER_FREIGHT_ORDER_PROVIDERS,
    DispatchReviewService,
    { provide: DispatchReviewPort, useExisting: DispatchReviewService },
  ],
  exports: [
    OrderCancellationService,
    DispatchService,
    CarrierBookingClient,
    DispatchRepository,
    RedisCarrierBreaker,
    OriginScopePort,
    SellerQuotePort,
    OrderParcelQuotePort,
    OrderFreightPort,
    DispatchReviewPort,
  ],
})
export class DispatchModule {
  static register(options: {
    imports: NonNullable<ModuleMetadata['imports']>;
  }): DynamicModule {
    return { module: DispatchModule, imports: options.imports };
  }
}
